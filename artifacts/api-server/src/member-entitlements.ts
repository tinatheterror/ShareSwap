import { db, iapSubscriptions, users } from "@workspace/db";
import { eq } from "drizzle-orm";

// A member's plan can come from two places: a Stripe subscription (bought on the web) and a store subscription (Apple or Google,
// bought in the mobile app, reported by RevenueCat). `users.subscription_tier` is the plan the rest of the app reads (borrow limit,
// fees); this module is the only thing that writes it. Whatever changes a source (the Stripe webhook, the Stripe sync, the
// RevenueCat webhook) stores that source's facts and then calls `applyEntitlements`.

export type Tier = "free" | "member" | "pro";
export type PlanSource = "stripe" | "apple" | "google";
export type IapStore = "app_store" | "play_store";

/** Stripe subscription statuses that grant the plan: paid up, in a trial, or in the payment-retry grace period. */
const STRIPE_LIVE_STATUSES = new Set(["active", "trialing", "past_due"]);
export const stripeGrantsTier = (status: string | null | undefined) => !!status && STRIPE_LIVE_STATUSES.has(status);

export interface IapFacts {
  store: IapStore;
  productId?: string | null;
  entitlementExpiresAt: Date | null;
  willRenew: boolean;
  billingIssue: boolean;
}

export interface EntitlementInputs {
  stripeTier: string | null | undefined;
  stripeStatus: string | null | undefined;
  iap: IapFacts | null;
  now?: Date;
}

export interface Entitlement {
  tier: Tier;
  /** Where the plan is paid for; null on Free. When both are live the store subscription is the one that stays. */
  source: PlanSource | null;
  stripeLive: boolean;
  iapLive: boolean;
  /** Both a live Stripe Member subscription and a live store subscription: the web one is to be cancelled at period end. */
  duplicate: boolean;
}

export const sourceOfStore = (store: IapStore): PlanSource => (store === "app_store" ? "apple" : "google");
export const iapIsLive = (iap: IapFacts | null | undefined, now: Date = new Date()) =>
  !!iap?.entitlementExpiresAt && iap.entitlementExpiresAt.getTime() > now.getTime();

/**
 * The plan from both sources. Pro (Stripe only) beats Member; Member is granted by either source. Nothing stacks: two live
 * Member subscriptions are still one Member plan. A Stripe Pro subscription is never reported as a duplicate, because the store
 * only sells Member and cancelling Pro would take something away that the store subscription does not replace.
 */
export function effectiveEntitlement(input: EntitlementInputs): Entitlement {
  const now = input.now ?? new Date();
  const stripeTier: Tier = input.stripeTier === "pro" || input.stripeTier === "member" ? input.stripeTier : "free";
  const stripeLive = stripeTier !== "free" && stripeGrantsTier(input.stripeStatus);
  const iapLive = iapIsLive(input.iap, now);
  const duplicate = stripeLive && iapLive && stripeTier === "member";

  if (stripeLive && stripeTier === "pro") return { tier: "pro", source: "stripe", stripeLive, iapLive, duplicate };
  if (iapLive && input.iap) return { tier: "member", source: sourceOfStore(input.iap.store), stripeLive, iapLive, duplicate };
  if (stripeLive) return { tier: "member", source: "stripe", stripeLive, iapLive, duplicate };
  return { tier: "free", source: null, stripeLive, iapLive, duplicate };
}

export interface EntitlementRecord {
  storedTier: string | null;
  stripeTier: string | null;
  stripeStatus: string | null;
  stripeSubscriptionId: string | null;
  iap: IapFacts | null;
}

export interface EntitlementStore {
  load(userId: number): Promise<EntitlementRecord | null>;
  setTier(userId: number, tier: Tier): Promise<void>;
}

export const dbEntitlementStore: EntitlementStore = {
  async load(userId) {
    const [row] = await db
      .select({
        storedTier: users.subscriptionTier,
        stripeTier: users.stripeTier,
        stripeStatus: users.stripeSubscriptionStatus,
        stripeSubscriptionId: users.stripeSubscriptionId,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!row) return null;
    const [iap] = await db.select().from(iapSubscriptions).where(eq(iapSubscriptions.userId, userId)).limit(1);
    return {
      ...row,
      iap: iap
        ? {
            store: iap.store as IapStore,
            productId: iap.productId,
            entitlementExpiresAt: iap.entitlementExpiresAt,
            willRenew: iap.willRenew,
            billingIssue: iap.billingIssue,
          }
        : null,
    };
  },
  async setTier(userId, tier) {
    await db.update(users).set({ subscriptionTier: tier }).where(eq(users.id, userId));
  },
};

export interface AppliedEntitlement extends Entitlement {
  /** The stored tier was different and has been rewritten. */
  changed: boolean;
  record: EntitlementRecord;
}

/** Works out the plan from what is stored for both sources and writes `subscription_tier` when it differs. Null for an unknown user. */
export async function applyEntitlements(
  userId: number,
  store: EntitlementStore = dbEntitlementStore,
  now: Date = new Date(),
): Promise<AppliedEntitlement | null> {
  const record = await store.load(userId);
  if (!record) return null;
  const result = effectiveEntitlement({ stripeTier: record.stripeTier, stripeStatus: record.stripeStatus, iap: record.iap, now });
  const changed = (record.storedTier ?? "free") !== result.tier;
  if (changed) {
    await store.setTier(userId, result.tier);
    console.log(`[entitlements] user ${userId}: tier ${record.storedTier ?? "free"} -> ${result.tier} (source ${result.source ?? "none"})`);
  }
  return { ...result, changed, record };
}

export const ALREADY_SUBSCRIBED_CODE = "ALREADY_SUBSCRIBED";

/** The answer to a request to start a web (Stripe) subscription while a store subscription is live, or null when it may go ahead. */
export async function stripeBlockedByStore(
  userId: number,
  store: EntitlementStore = dbEntitlementStore,
  now: Date = new Date(),
): Promise<{ status: 409; body: { code: typeof ALREADY_SUBSCRIBED_CODE; source: PlanSource; message: string } } | null> {
  const record = await store.load(userId);
  if (!record?.iap || !iapIsLive(record.iap, now)) return null;
  const source = sourceOfStore(record.iap.store);
  return {
    status: 409,
    body: {
      code: ALREADY_SUBSCRIBED_CODE,
      source,
      message: `You already have the Member plan through ${source === "apple" ? "the App Store" : "Google Play"}. Manage it there; there is nothing to buy here.`,
    },
  };
}
