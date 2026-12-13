import { and, eq } from "drizzle-orm";
import type Stripe from "stripe";
import { db, notifications, users } from "@workspace/db";
import { applyEntitlements, type AppliedEntitlement, type EntitlementStore } from "./member-entitlements.js";
import { sendDuplicateSubscriptionEmail } from "./mail.js";
import { sendPushToUser } from "./push-notifications.js";
import { getUncachableStripeClient } from "./stripe.server.js";

/** What the member is told, word for word, when a web subscription is ended because a store subscription is live. */
export const DUPLICATE_SUBSCRIPTION_MESSAGE =
  "You were subscribed twice. We've cancelled your web subscription at the end of its current month. Nothing else to do.";
export const DUPLICATE_SUBSCRIPTION_TITLE = "You were subscribed twice";
export const DUPLICATE_NOTIFICATION_TYPE = "subscription_duplicate";

export type DuplicateStripe = Pick<Stripe, "subscriptions">;

export interface ReconcileDeps {
  store?: EntitlementStore;
  getStripe?: () => Promise<DuplicateStripe>;
  /** Tells the member (in-app notification, push and email); tests replace it. */
  notifyDuplicate?: (userId: number) => Promise<void>;
  now?: Date;
}

export type DuplicateOutcome = "none" | "cancelled" | "already_cancelling" | "gone" | "failed";

// One reconcile per member at a time in this process, so the Stripe webhook and a RevenueCat webhook arriving together cannot both
// end the web subscription and both tell the member.
const running = new Map<number, Promise<unknown>>();
function serialized<T>(userId: number, work: () => Promise<T>): Promise<T> {
  const previous = running.get(userId) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(work);
  running.set(userId, next);
  const clear = () => {
    if (running.get(userId) === next) running.delete(userId);
  };
  next.then(clear, clear);
  return next;
}

/** The in-app notification, the push and the email. */
export async function notifyDuplicateSubscription(userId: number): Promise<void> {
  const [row] = await db.select({ email: users.email, name: users.displayName }).from(users).where(eq(users.id, userId)).limit(1);
  const [already] = await db
    .select({ id: notifications.id })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), eq(notifications.type, DUPLICATE_NOTIFICATION_TYPE), eq(notifications.isRead, false)))
    .limit(1);
  if (!already) {
    await db.insert(notifications).values({ userId, type: DUPLICATE_NOTIFICATION_TYPE, title: DUPLICATE_SUBSCRIPTION_TITLE, message: DUPLICATE_SUBSCRIPTION_MESSAGE, isRead: false });
  }
  try {
    await sendPushToUser(userId, { title: DUPLICATE_SUBSCRIPTION_TITLE, body: DUPLICATE_SUBSCRIPTION_MESSAGE, data: { screen: "subscription", type: DUPLICATE_NOTIFICATION_TYPE } }, "payments");
  } catch (error) {
    console.error("[entitlements] duplicate-subscription push failed:", error);
  }
  if (row?.email) await sendDuplicateSubscriptionEmail(row.email, DUPLICATE_SUBSCRIPTION_MESSAGE, row.name ?? undefined);
}

/**
 * Sets the member's web (Stripe) subscription to end at the end of its current period, with no refund, and tells them. Only acts on
 * a live subscription that is not already ending, so running it again (the update it makes comes back as another Stripe webhook)
 * does nothing and the member is told once.
 */
export async function cancelDuplicateStripeSubscription(
  stripe: DuplicateStripe,
  subscriptionId: string,
  notify: (userId: number) => Promise<void>,
  userId: number,
): Promise<DuplicateOutcome> {
  let subscription: Stripe.Subscription;
  try {
    subscription = await stripe.subscriptions.retrieve(subscriptionId);
  } catch (error) {
    const err = error as { statusCode?: number; code?: string };
    if (err?.statusCode === 404 || err?.code === "resource_missing") return "gone";
    throw error;
  }
  if (!["active", "trialing", "past_due"].includes(subscription.status)) return "gone";
  if (subscription.cancel_at_period_end || subscription.cancel_at) return "already_cancelling";
  await stripe.subscriptions.update(
    subscriptionId,
    { cancel_at_period_end: true, proration_behavior: "none", metadata: { ...subscription.metadata, endedBecause: "duplicate_store_subscription" } },
    { idempotencyKey: `duplicate-cancel-${subscriptionId}` },
  );
  console.log(`[entitlements] user ${userId}: web subscription ${subscriptionId} set to end at period end (a store subscription is live)`);
  try {
    await notify(userId);
  } catch (error) {
    console.error(`[entitlements] user ${userId}: could not tell the member about the duplicate subscription:`, error);
  }
  return "cancelled";
}

export interface Reconciled extends AppliedEntitlement {
  duplicateOutcome: DuplicateOutcome;
}

/**
 * Called after either source changes: works out the plan from both (member-entitlements.ts) and, when a Stripe Member subscription
 * and a store subscription are both live, ends the Stripe one at its period end. Never throws for the duplicate step: the plan has
 * already been written, and a Stripe outage must not fail a webhook that Apple or Google would retry for days.
 */
export function reconcileMember(userId: number, deps: ReconcileDeps = {}): Promise<Reconciled | null> {
  return serialized(userId, async () => {
    const applied = await applyEntitlements(userId, deps.store, deps.now);
    if (!applied) return null;
    let duplicateOutcome: DuplicateOutcome = "none";
    if (applied.duplicate && applied.record.stripeSubscriptionId) {
      try {
        const stripe = await (deps.getStripe ?? getUncachableStripeClient)();
        duplicateOutcome = await cancelDuplicateStripeSubscription(stripe, applied.record.stripeSubscriptionId, deps.notifyDuplicate ?? notifyDuplicateSubscription, userId);
      } catch (error) {
        duplicateOutcome = "failed";
        console.error(`[entitlements] user ${userId}: could not end the duplicate web subscription (will retry on the next event):`, error);
      }
    }
    return { ...applied, duplicateOutcome };
  });
}
