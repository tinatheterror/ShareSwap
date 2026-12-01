// Referrals: a member shares their code; when the friend who joined with it becomes fully Verified (an approved ID and a usable card),
// the referrer gets 10 ShareCoins and the friend gets 5 (the 10 stops at 20 friends a month; the 5 does not). Decided once per referred account, in awardReferralIfVerified, which
// completeVerificationIfReady calls. It replaces the old rule (first completed transaction).

import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, notifications, referrals, shareCoinsTransactions, users, verifications } from "@workspace/db";
import { cardIsUsable } from "./card-usable";
import { isEmailShaped } from "./public-identity";

export const REFERRER_REWARD = 10;
export const FRIEND_REWARD = 5;
/** Referrals the referrer is paid for per calendar month (UTC). Beyond it the referral still counts and the friend still gets their
 *  welcome bonus; only the referrer's 10 is not paid. */
export const MAX_REWARDED_REFERRALS_PER_MONTH = 20;
export const REFERRAL_NOT_FOUND_CODE = "REFERRAL_CODE_NOT_FOUND";
export const REFERRAL_NOT_FOUND_MESSAGE = "Referral code not found";

const LOCK_NAMESPACE = 7312;

export type ReferralOutcome = "paid" | "monthly_cap" | "blocked_same_device" | "blocked_same_card" | "blocked_self";

/** What a referral shows as in stats: it counts when the friend got Verified and it was not stopped as a fraud check. */
export const COUNTED_OUTCOMES: ReferralOutcome[] = ["paid", "monthly_cap"];

export type ReferralAward =
  | { status: "none" } // the member was not referred, or it was decided already
  | { status: "not_verified" }
  | { status: "retry" } // the card check could not reach Stripe; it stays pending and is tried again
  | { status: ReferralOutcome; referrerId: number };

export interface ReferralDeps {
  now?: () => Date;
  /** The card's Stripe fingerprint (the same physical card gives the same one on any account); null with no card. */
  cardFingerprint?: (userId: number) => Promise<string | null>;
}

/** The start of the calendar month (UTC) the date falls in, and of the next one. */
export function monthBounds(now: Date): { start: Date; next: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    next: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

/** The owner of a referral code (letters of either case), or null. */
export async function findReferrerByCode(code: unknown) {
  if (typeof code !== "string") return null;
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 64) return null;
  const [referrer] = await db
    .select({ id: users.id, deviceFingerprint: users.deviceFingerprint, fullName: users.fullName, displayName: users.displayName })
    .from(users)
    .where(inArray(users.referralCode, [...new Set([trimmed, trimmed.toUpperCase()])]))
    .limit(1);
  return referrer ?? null;
}

/** "Tina L.": the first name and the initial of the last, from the full name; the display name when there is no full name. */
export function inviterLabel(person: { fullName?: string | null; displayName?: string | null }): string | null {
  const words = (person.fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2 && !isEmailShaped(person.fullName)) return `${words[0]} ${Array.from(words[words.length - 1])[0].toLocaleUpperCase()}.`;
  if (words.length === 1 && !isEmailShaped(words[0])) return words[0];
  const display = (person.displayName ?? "").trim();
  return display && !isEmailShaped(display) ? display : null;
}

async function stripeCardFingerprint(userId: number): Promise<string | null> {
  const [row] = await db.select({ method: users.stripePaymentMethodId }).from(users).where(eq(users.id, userId)).limit(1);
  if (!row?.method) return null;
  const { getUncachableStripeClient } = await import("./stripe.server");
  const stripe = await getUncachableStripeClient();
  const method = await stripe.paymentMethods.retrieve(row.method);
  return method.card?.fingerprint ?? null;
}

async function isFullyVerified(userId: number): Promise<boolean> {
  const [user] = await db
    .select({ card: users.stripePaymentMethodId, expMonth: users.paymentMethodExpMonth, expYear: users.paymentMethodExpYear })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user || !cardIsUsable({ stripePaymentMethodId: user.card, expMonth: user.expMonth, expYear: user.expYear })) return false;
  const [approved] = await db
    .select({ id: verifications.id })
    .from(verifications)
    .where(and(eq(verifications.userId, userId), eq(verifications.status, "approved")))
    .limit(1);
  return !!approved;
}

/**
 * Decide the referral of a member who is fully Verified, once. Stopped (and settled, so it is never paid later) when the friend and
 * the referrer are the same account, share a device, or share a card. Past the referrer's monthly limit it counts, the referrer is not paid, and the friend still gets their 5.
 * Safe to call again and again: a referral that has an outcome is left alone.
 */
export async function awardReferralIfVerified(friendId: number, deps: ReferralDeps = {}): Promise<ReferralAward> {
  const now = deps.now?.() ?? new Date();
  const cardFingerprint = deps.cardFingerprint ?? stripeCardFingerprint;

  const [pending] = await db
    .select()
    .from(referrals)
    .where(and(eq(referrals.referredUserId, friendId), isNull(referrals.rewardOutcome)))
    .limit(1);
  if (!pending || !pending.referrerId) return { status: "none" };
  const referrerId = pending.referrerId;
  if (!(await isFullyVerified(friendId))) return { status: "not_verified" };

  let sameCard = false;
  if (referrerId !== friendId) {
    try {
      // The referrer's card first: with none on file there is nothing to match, and Stripe is not asked about the friend's.
      const referrerCard = await cardFingerprint(referrerId);
      if (referrerCard) sameCard = referrerCard === (await cardFingerprint(friendId));
    } catch (error) {
      console.error(`[referral] card check failed for referral ${pending.id}; it stays pending:`, error instanceof Error ? error.message : error);
      return { status: "retry" };
    }
  }

  return db.transaction(async (tx): Promise<ReferralAward> => {
    // Two friends of one referrer getting Verified together must not slip past the monthly limit.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE}, ${referrerId})`);
    const [row] = await tx
      .select()
      .from(referrals)
      .where(and(eq(referrals.id, pending.id), isNull(referrals.rewardOutcome)))
      .for("update");
    if (!row) return { status: "none" };

    const [referrer] = await tx.select({ deviceFingerprint: users.deviceFingerprint }).from(users).where(eq(users.id, referrerId)).limit(1);
    const [friend] = await tx.select({ deviceFingerprint: users.deviceFingerprint }).from(users).where(eq(users.id, friendId)).limit(1);
    const referrerDevice = referrer?.deviceFingerprint || row.referrerDeviceFingerprint;
    const friendDevice = row.referredDeviceFingerprint || friend?.deviceFingerprint;

    let outcome: ReferralOutcome;
    if (referrerId === friendId) outcome = "blocked_self";
    else if (referrerDevice && friendDevice && referrerDevice === friendDevice) outcome = "blocked_same_device";
    else if (sameCard) outcome = "blocked_same_card";
    else {
      const { start, next } = monthBounds(now);
      const [{ n }] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(referrals)
        .where(and(eq(referrals.referrerId, referrerId), eq(referrals.rewardOutcome, "paid"), gte(referrals.rewardedAt, start), lt(referrals.rewardedAt, next)));
      outcome = n >= MAX_REWARDED_REFERRALS_PER_MONTH ? "monthly_cap" : "paid";
    }

    if (outcome !== "paid" && outcome !== "monthly_cap") {
      console.log(`🚫 Referral ${row.id} not paid: ${outcome} (referrer ${referrerId}, friend ${friendId})`);
      await tx.update(referrals).set({ rewardOutcome: outcome, referredVerifiedAt: now }).where(eq(referrals.id, row.id));
      return { status: outcome, referrerId };
    }

    // The friend's welcome bonus is paid either way; the referrer's 10 only while they are under the monthly limit.
    const referrerPaid = outcome === "paid";
    await tx.insert(shareCoinsTransactions).values([
      ...(referrerPaid ? [{ userId: referrerId, amount: REFERRER_REWARD.toString(), description: "Referral bonus: Your friend got verified", transactionType: "EARNED" }] : []),
      { userId: friendId, amount: FRIEND_REWARD.toString(), description: "Welcome bonus: Joined with a referral and got verified", transactionType: "EARNED" },
    ]);
    if (referrerPaid) await tx.update(users).set({ shareCoins: sql`share_coins + ${REFERRER_REWARD}` }).where(eq(users.id, referrerId));
    await tx.update(users).set({ shareCoins: sql`share_coins + ${FRIEND_REWARD}` }).where(eq(users.id, friendId));
    await tx
      .update(referrals)
      .set(
        referrerPaid
          ? { rewardOutcome: "paid", referredVerifiedAt: now, isRewardClaimed: true, completedFirstTransaction: true, rewardedAt: now }
          : { rewardOutcome: "monthly_cap", referredVerifiedAt: now },
      )
      .where(eq(referrals.id, row.id));
    await tx.insert(notifications).values([
      ...(referrerPaid
        ? [{
            userId: referrerId, type: "referral_joined", title: "Your Referral Paid Off!",
            message: `Your friend got verified. You earned ${REFERRER_REWARD} ShareCoins!`, isRead: false,
          }]
        : []),
      {
        userId: friendId, type: "system", title: "Welcome Bonus!",
        message: `You earned ${FRIEND_REWARD} ShareCoins for joining with a referral and getting verified. Happy sharing!`, isRead: false,
      },
    ]);
    console.log(`🎉 Referral ${row.id} ${referrerPaid ? `paid: ${REFERRER_REWARD} to ${referrerId}, ` : `over ${referrerId}'s monthly limit: nothing to the referrer, `}${FRIEND_REWARD} to ${friendId}`);
    return { status: outcome, referrerId };
  });
}

/**
 * Referrals made before this rule (or whose card check was unreachable): pay the ones whose friend is already Verified and has not been
 * decided. Run at start-up; safe to run any number of times.
 */
export async function payPendingReferrals(deps: ReferralDeps = {}): Promise<Record<string, number>> {
  const pending = await db
    .select({ friendId: referrals.referredUserId })
    .from(referrals)
    .innerJoin(users, eq(users.id, referrals.referredUserId))
    .where(and(isNull(referrals.rewardOutcome), eq(users.isVerified, true)));
  const counts: Record<string, number> = {};
  for (const { friendId } of pending) {
    if (!friendId) continue;
    try {
      const result = await awardReferralIfVerified(friendId, deps);
      counts[result.status] = (counts[result.status] ?? 0) + 1;
    } catch (error) {
      console.error(`[referral] could not decide the referral of user ${friendId}:`, error instanceof Error ? error.message : error);
      counts.error = (counts.error ?? 0) + 1;
    }
  }
  return counts;
}
