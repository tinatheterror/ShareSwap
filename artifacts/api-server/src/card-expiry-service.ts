import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, notifications, users } from "@workspace/db";
import { cardExpiresAt, cardIsUsable } from "./card-usable";
import { dbCardStore, syncCardWithStripe, type CardStore, type CardSyncStripe } from "./card-sync";
import { sendPushToUser } from "./push-notifications";
import { completeVerificationIfReady } from "./verification-completion";

// A saved card has an expiry month. 30 days before it the member is told (in the app and by push); when it passes they are told again and the
// Verified badge goes off, because the badge means a usable card on file. Before either, the card is refreshed from Stripe: the card updater may
// already have given it a new expiry, in which case nothing happens. Adding a valid card (or the updater doing it) turns the badge back on
// without a second reward (verification-completion.ts). Each notice is sent once per card expiry: it is recorded as a notification, and a
// notification with the same type and wording is not sent again.

export const CARD_EXPIRY_JOB = "card-expiry";
export const CARD_EXPIRY_EVERY_MS = 24 * 60 * 60 * 1000;
export const CARD_EXPIRY_WARNING_DAYS = 30;
export const CARD_EXPIRING_TYPE = "card_expiring";
export const CARD_EXPIRED_TYPE = "card_expired";
/** Where both notices lead, in the web and mobile apps. */
export const UPDATE_PAYMENT_METHOD_PATH = "/payment-methods";

const DAY_MS = 86_400_000;

export interface ExpiringCard {
  userId: number;
  brand: string | null;
  last4: string | null;
  expMonth: number;
  expYear: number;
}

const brandLabel = (brand: string | null) => (brand ? brand.charAt(0).toUpperCase() + brand.slice(1) : "Your");
const cardWords = (card: ExpiringCard) => `${brandLabel(card.brand)} card${card.last4 ? ` ending ${card.last4}` : ""}`;
const expiryLabel = (card: ExpiringCard) => `${String(card.expMonth).padStart(2, "0")}/${card.expYear}`;

export function cardExpiringCopy(card: ExpiringCard) {
  return {
    type: CARD_EXPIRING_TYPE,
    title: "Your card expires soon",
    message: `Your ${cardWords(card)} expires ${expiryLabel(card)}. Update your payment method to stay verified.`,
  };
}

export function cardExpiredCopy(card: ExpiringCard) {
  return {
    type: CARD_EXPIRED_TYPE,
    title: "Your card has expired",
    message: `Your ${cardWords(card)} expired ${expiryLabel(card)}. Update your payment method to get your Verified badge back and keep borrowing and renting.`,
  };
}

export interface CardExpirySweepResult {
  /** Cards found: past their expiry month, and expiring within the warning window. */
  expiredFound: number;
  expiringFound: number;
  /** Refreshed from Stripe with a usable expiry, so nothing was needed. */
  refreshed: number;
  /** Stripe no longer has the card; it was cleared like a removal. */
  cleared: number;
  /** Members whose badge was switched off. */
  badgesCleared: number;
  /** Notices sent (the in-app notification and the push each count once per notice). */
  expiredNotices: number;
  warnings: number;
  failed: number;
}

export interface CardExpirySweepOptions {
  now?: Date;
  /** Count only: no Stripe calls, no writes, no notices. */
  dryRun?: boolean;
  getStripe: () => Promise<CardSyncStripe>;
  store?: CardStore;
  push?: typeof sendPushToUser;
}

const monthIndex = (year: number, month: number) => year * 12 + month;

async function candidates(now: Date, which: "expired" | "expiring"): Promise<ExpiringCard[]> {
  const index = monthIndex(now.getUTCFullYear(), now.getUTCMonth() + 1);
  const month = sql`(${users.paymentMethodExpYear} * 12 + ${users.paymentMethodExpMonth})`;
  const rows = await db
    .select({ userId: users.id, brand: users.paymentMethodBrand, last4: users.paymentMethodLast4, expMonth: users.paymentMethodExpMonth, expYear: users.paymentMethodExpYear })
    .from(users)
    .where(and(
      isNotNull(users.stripePaymentMethodId),
      isNotNull(users.paymentMethodExpMonth),
      isNotNull(users.paymentMethodExpYear),
      // Expired: the expiry month is before this one. Expiring: this month or the next (the exact 30-day test is made below).
      which === "expired" ? sql`${month} < ${index}` : sql`${month} >= ${index} AND ${month} <= ${index + 1}`,
    ));
  return rows.map((r) => ({ ...r, expMonth: Number(r.expMonth), expYear: Number(r.expYear) }));
}

async function alreadyNotified(userId: number, copy: { type: string; message: string }): Promise<boolean> {
  const [row] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.type, copy.type), eq(notifications.message, copy.message)))
    .limit(1);
  return !!row;
}

async function notify(userId: number, copy: { type: string; title: string; message: string }, push: typeof sendPushToUser): Promise<boolean> {
  if (await alreadyNotified(userId, copy)) return false;
  await db.insert(notifications).values({ userId, type: copy.type, title: copy.title, message: copy.message, isRead: false });
  await push(userId, { title: copy.title, body: copy.message, data: { screen: "payment-methods", type: copy.type } }, "payments");
  return true;
}

/** Re-reads the member's card after a refresh: the stored fields now, or null when the card is gone. */
async function currentCard(userId: number): Promise<{ card: ExpiringCard; id: string } | null> {
  const [row] = await db
    .select({ id: users.stripePaymentMethodId, brand: users.paymentMethodBrand, last4: users.paymentMethodLast4, expMonth: users.paymentMethodExpMonth, expYear: users.paymentMethodExpYear })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row?.id) return null;
  return { id: row.id, card: { userId, brand: row.brand, last4: row.last4, expMonth: Number(row.expMonth), expYear: Number(row.expYear) } };
}

export async function sweepCardExpiry(options: CardExpirySweepOptions): Promise<CardExpirySweepResult> {
  const now = options.now ?? new Date();
  const store = options.store ?? dbCardStore;
  const push = options.push ?? sendPushToUser;
  const result: CardExpirySweepResult = { expiredFound: 0, expiringFound: 0, refreshed: 0, cleared: 0, badgesCleared: 0, expiredNotices: 0, warnings: 0, failed: 0 };

  const expired = await candidates(now, "expired");
  const soon = (await candidates(now, "expiring")).filter((card) => {
    const end = cardExpiresAt(card.expMonth, card.expYear);
    return !!end && end.getTime() > now.getTime() && end.getTime() - now.getTime() <= CARD_EXPIRY_WARNING_DAYS * DAY_MS;
  });
  result.expiredFound = expired.length;
  result.expiringFound = soon.length;
  if (options.dryRun) return result;

  const stripe = expired.length + soon.length > 0 ? await options.getStripe() : null;

  /** Refresh from Stripe; returns the card as it is after, or null when it is gone (and already cleared) or Stripe could not be asked. */
  const refresh = async (userId: number): Promise<{ card: ExpiringCard; id: string } | null | "unchecked"> => {
    try {
      const synced = await syncCardWithStripe(stripe!, store, userId);
      if (synced.state === "cleared") {
        result.cleared += 1;
        return null;
      }
    } catch (error) {
      console.error(`[card-expiry] could not refresh the card of user ${userId} from Stripe; using what is stored:`, error);
      return "unchecked";
    }
    return currentCard(userId);
  };

  for (const stored of expired) {
    try {
      const fresh = await refresh(stored.userId);
      if (fresh === null) continue;
      const card = fresh === "unchecked" ? stored : fresh.card;
      if (cardIsUsable({ stripePaymentMethodId: "x", expMonth: card.expMonth, expYear: card.expYear }, now)) {
        // The card updater gave it a new expiry: it is usable again, so the badge comes back if it had been switched off (no second reward).
        result.refreshed += 1;
        const [badge] = await db.select({ isVerified: users.isVerified }).from(users).where(eq(users.id, stored.userId)).limit(1);
        if (!badge?.isVerified) await completeVerificationIfReady(stored.userId);
        continue;
      }
      const switchedOff = await db
        .update(users)
        .set({ isVerified: false })
        .where(and(eq(users.id, stored.userId), eq(users.isVerified, true)))
        .returning({ id: users.id });
      if (switchedOff.length > 0) result.badgesCleared += 1;
      if (await notify(stored.userId, cardExpiredCopy(card), push)) result.expiredNotices += 1;
    } catch (error) {
      result.failed += 1;
      console.error(`[card-expiry] could not process the expired card of user ${stored.userId}:`, error);
    }
  }

  for (const stored of soon) {
    try {
      const fresh = await refresh(stored.userId);
      if (fresh === null) continue;
      const card = fresh === "unchecked" ? stored : fresh.card;
      const end = cardExpiresAt(card.expMonth, card.expYear);
      // A new expiry from the card updater may be well beyond the window: then there is nothing to warn about.
      if (!end || end.getTime() - now.getTime() > CARD_EXPIRY_WARNING_DAYS * DAY_MS) {
        result.refreshed += 1;
        continue;
      }
      if (end.getTime() <= now.getTime()) continue; // it expired while we were looking: the next run handles it
      if (await notify(stored.userId, cardExpiringCopy(card), push)) result.warnings += 1;
    } catch (error) {
      result.failed += 1;
      console.error(`[card-expiry] could not warn user ${stored.userId} about the expiring card:`, error);
    }
  }
  return result;
}
