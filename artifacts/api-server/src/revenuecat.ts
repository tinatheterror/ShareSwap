import { timingSafeEqual, createHash } from "node:crypto";
import type { Request, Response } from "express";
import { db, iapSubscriptions, users } from "@workspace/db";
import { eq } from "drizzle-orm";
import { reconcileMember, type ReconcileDeps, type Reconciled } from "./member-reconcile.js";
import type { IapFacts, IapStore } from "./member-entitlements.js";

// RevenueCat is the record of what a member bought in the App Store or Google Play. Its webhook says "something changed for this
// member"; we never act on what the event says, we ask RevenueCat for the member's current state (like the Stripe sync does), so a
// replayed, late or out-of-order event cannot set a wrong plan.
//
// The RevenueCat app user id IS our user id (the app calls Purchases.logIn(String(user.id)) after sign-in).

/** The entitlement the Member product is attached to in RevenueCat. */
export const MEMBER_ENTITLEMENT = "member";
export const REVENUECAT_WEBHOOK_AUTH_ENV = "REVENUECAT_WEBHOOK_AUTH";
export const REVENUECAT_SECRET_KEY_ENV = "REVENUECAT_SECRET_KEY";
export const REVENUECAT_API = "https://api.revenuecat.com/v1";

// ── Reading a member's state ───────────────────────────────────────────────────────────────────────────────────────────

export interface RevenueCatSubscriberResponse {
  subscriber?: {
    entitlements?: Record<string, { expires_date?: string | null; grace_period_expires_date?: string | null; product_identifier?: string } | undefined>;
    subscriptions?: Record<
      string,
      { expires_date?: string | null; store?: string; unsubscribe_detected_at?: string | null; billing_issues_detected_at?: string | null } | undefined
    >;
  };
}

const STORES: Record<string, IapStore> = { app_store: "app_store", play_store: "play_store" };

const dateOf = (value: string | null | undefined): Date | null => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * What the member holds from the App Store or Google Play, from RevenueCat's subscriber record. Null when they have no Member entitlement
 * or it came from somewhere else (a promotional grant, Stripe billing inside RevenueCat). An entitlement with no expiry date is not
 * treated as live: the store only sells renewing subscriptions, so a "forever" entitlement is a manual grant nobody meant to be a plan.
 * RevenueCat keeps the entitlement on through the billing grace period, which is when `grace_period_expires_date` is later than the expiry.
 */
export function factsFromSubscriber(response: RevenueCatSubscriberResponse | null | undefined): IapFacts | null {
  const subscriber = response?.subscriber;
  const entitlement = subscriber?.entitlements?.[MEMBER_ENTITLEMENT];
  if (!entitlement?.product_identifier) return null;
  const subscription = subscriber?.subscriptions?.[entitlement.product_identifier];
  const store = subscription?.store ? STORES[subscription.store] : undefined;
  if (!store) return null;
  const expires = dateOf(entitlement.expires_date);
  const grace = dateOf(entitlement.grace_period_expires_date);
  const entitlementExpiresAt = expires && grace && grace > expires ? grace : expires;
  const billingIssue = !!subscription?.billing_issues_detected_at;
  return {
    store,
    productId: entitlement.product_identifier,
    entitlementExpiresAt,
    willRenew: !subscription?.unsubscribe_detected_at && !billingIssue,
    billingIssue,
  };
}

export interface RevenueCatClient {
  /** The member's subscriber record, or null when RevenueCat has none. Throws when RevenueCat cannot be reached. */
  getSubscriber(appUserId: string): Promise<RevenueCatSubscriberResponse | null>;
  /** Deletes the subscriber (account deletion). A subscriber that is already gone is success. */
  deleteSubscriber(appUserId: string): Promise<void>;
}

export class RevenueCatNotConfiguredError extends Error {
  constructor() {
    super(`${REVENUECAT_SECRET_KEY_ENV} is not set`);
    this.name = "RevenueCatNotConfiguredError";
  }
}

export function createRevenueCatClient(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): RevenueCatClient {
  const call = async (method: "GET" | "DELETE", appUserId: string) => {
    const key = env[REVENUECAT_SECRET_KEY_ENV]?.trim();
    if (!key) throw new RevenueCatNotConfiguredError();
    const response = await fetchImpl(`${REVENUECAT_API}/subscribers/${encodeURIComponent(appUserId)}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    return response;
  };
  return {
    async getSubscriber(appUserId) {
      const response = await call("GET", appUserId);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`RevenueCat answered ${response.status} reading a subscriber`);
      return (await response.json()) as RevenueCatSubscriberResponse;
    },
    async deleteSubscriber(appUserId) {
      const response = await call("DELETE", appUserId);
      if (response.status === 404 || response.ok) return;
      throw new Error(`RevenueCat answered ${response.status} deleting a subscriber`);
    },
  };
}

// ── Storing it and reconciling the plan ────────────────────────────────────────────────────────────────────────────────

export interface IapRowStore {
  userExists(userId: number): Promise<boolean>;
  hasRow(userId: number): Promise<boolean>;
  /** Stores what RevenueCat says; null clears the entitlement (the row stays, so the history of the store stays visible). */
  save(userId: number, facts: IapFacts | null, eventId: string | null): Promise<void>;
}

export const dbIapRowStore: IapRowStore = {
  async userExists(userId) {
    const [row] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
    return !!row;
  },
  async hasRow(userId) {
    const [row] = await db.select({ id: iapSubscriptions.id }).from(iapSubscriptions).where(eq(iapSubscriptions.userId, userId)).limit(1);
    return !!row;
  },
  async save(userId, facts, eventId) {
    if (!facts) {
      await db
        .update(iapSubscriptions)
        .set({ entitlementExpiresAt: null, willRenew: false, billingIssue: false, lastEventId: eventId, updatedAt: new Date() })
        .where(eq(iapSubscriptions.userId, userId));
      return;
    }
    const values = {
      store: facts.store,
      productId: facts.productId ?? null,
      entitlementExpiresAt: facts.entitlementExpiresAt,
      willRenew: facts.willRenew,
      billingIssue: facts.billingIssue,
      lastEventId: eventId,
      updatedAt: new Date(),
    };
    await db.insert(iapSubscriptions).values({ userId, ...values }).onConflictDoUpdate({ target: iapSubscriptions.userId, set: values });
  },
};

export interface RevenueCatDeps {
  client?: RevenueCatClient;
  rows?: IapRowStore;
  reconcile?: ReconcileDeps;
}

export type SyncResult = { synced: false; reason: "unknown_user" } | { synced: true; plan: Reconciled | null; facts: IapFacts | null };

/** Reads the member from RevenueCat, stores it and recomputes the plan (ending a duplicate web subscription if there is one). */
export async function syncMemberFromRevenueCat(userId: number, deps: RevenueCatDeps = {}, eventId: string | null = null): Promise<SyncResult> {
  const rows = deps.rows ?? dbIapRowStore;
  const client = deps.client ?? createRevenueCatClient();
  if (!(await rows.userExists(userId))) return { synced: false, reason: "unknown_user" };
  const facts = factsFromSubscriber(await client.getSubscriber(String(userId)));
  // A member RevenueCat has never heard of and who has no row needs nothing written.
  if (facts || (await rows.hasRow(userId))) await rows.save(userId, facts, eventId);
  return { synced: true, plan: await reconcileMember(userId, deps.reconcile), facts };
}

const lastRefresh = new Map<number, number>();
/** For the status screen: re-reads a member who has a store subscription, at most once per `minIntervalMs`, and never throws. */
export async function refreshStoreSubscription(userId: number, deps: RevenueCatDeps & { minIntervalMs?: number; now?: () => number } = {}): Promise<void> {
  const rows = deps.rows ?? dbIapRowStore;
  const now = (deps.now ?? Date.now)();
  if (now - (lastRefresh.get(userId) ?? 0) < (deps.minIntervalMs ?? 60_000)) return;
  try {
    if (!(await rows.hasRow(userId))) return;
    lastRefresh.set(userId, now);
    await syncMemberFromRevenueCat(userId, deps);
  } catch (error) {
    if (!(error instanceof RevenueCatNotConfiguredError)) console.warn(`[revenuecat] could not refresh user ${userId}:`, error);
  }
}

/** Account deletion: removes the member's RevenueCat subscriber. A no-op until the RevenueCat key is set. */
export function createRevenueCatCleanup(env: NodeJS.ProcessEnv = process.env, client: RevenueCatClient = createRevenueCatClient(env)) {
  return async (userId: number): Promise<void> => {
    if (!env[REVENUECAT_SECRET_KEY_ENV]?.trim()) return;
    await client.deleteSubscriber(String(userId));
  };
}

// ── The webhook ────────────────────────────────────────────────────────────────────────────────────────────────────────

const digest = (value: string) => createHash("sha256").update(value).digest();

/** RevenueCat sends the Authorization value exactly as it was typed into its dashboard; "Bearer <secret>" and the bare secret both match. */
export function webhookAuthorized(header: unknown, secret: string | undefined): boolean {
  const expected = secret?.trim();
  if (!expected || typeof header !== "string") return false;
  const given = header.trim();
  return timingSafeEqual(digest(given), digest(expected)) || timingSafeEqual(digest(given), digest(`Bearer ${expected}`));
}

/** Boot check: the webhook secret missing only warns (names only), so the app can deploy before the RevenueCat dashboard exists. */
export function revenueCatBootWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
  const missing = [REVENUECAT_WEBHOOK_AUTH_ENV, REVENUECAT_SECRET_KEY_ENV].filter((name) => !env[name]?.trim());
  return missing.length
    ? [`${missing.join(" and ")} ${missing.length > 1 ? "are" : "is"} not set: purchases in the iOS and Android apps are not recognised until they are.`]
    : [];
}

/** The member ids an event is about: the app user, plus both sides of a transfer. Anonymous and non-numeric ids are ignored. */
export function memberIdsOfEvent(event: Record<string, unknown>): number[] {
  const raw: unknown[] = [event.app_user_id, event.original_app_user_id];
  for (const key of ["transferred_from", "transferred_to"]) if (Array.isArray(event[key])) raw.push(...(event[key] as unknown[]));
  const ids = new Set<number>();
  for (const value of raw) {
    if (typeof value === "string" && /^[1-9][0-9]{0,9}$/.test(value)) ids.add(Number(value));
  }
  return [...ids];
}

/**
 * Fails closed: without the secret, or with a wrong Authorization header, the request is refused and nothing is read or changed.
 * Answers 200 for events that need nothing (a test event, an unknown member), and 500 when RevenueCat or the database failed so
 * RevenueCat sends the event again.
 */
export function revenueCatWebhookHandler(deps: RevenueCatDeps & { getSecret?: () => string | undefined } = {}) {
  const getSecret = deps.getSecret ?? (() => process.env[REVENUECAT_WEBHOOK_AUTH_ENV]);
  return async (req: Request, res: Response) => {
    const secret = getSecret()?.trim();
    if (!secret) {
      console.error(`RevenueCat webhook rejected: ${REVENUECAT_WEBHOOK_AUTH_ENV} is not set.`);
      return res.status(503).json({ error: "Webhook not configured" });
    }
    if (!webhookAuthorized(req.headers.authorization, secret)) {
      console.error("RevenueCat webhook rejected: wrong or missing Authorization header.");
      return res.status(401).json({ error: "Unauthorized" });
    }
    const event = (req.body as { event?: Record<string, unknown> } | undefined)?.event;
    if (!event || typeof event !== "object" || typeof event.type !== "string") return res.status(400).json({ error: "Not a RevenueCat event" });
    if (event.type === "TEST") return res.json({ received: true });

    const ids = memberIdsOfEvent(event);
    if (!ids.length) {
      console.log(`[revenuecat] ${event.type} for ${String(event.app_user_id)}: not a ShareSwap member id, ignored`);
      return res.json({ received: true, ignored: true });
    }
    try {
      const eventId = typeof event.id === "string" ? event.id : null;
      for (const id of ids) {
        const result = await syncMemberFromRevenueCat(id, deps, eventId);
        console.log(`[revenuecat] ${event.type} for user ${id}: ${result.synced ? `tier ${result.plan?.tier ?? "?"}, source ${result.plan?.source ?? "none"}` : result.reason}`);
      }
      return res.json({ received: true });
    } catch (error) {
      console.error("RevenueCat webhook processing error:", error);
      return res.status(500).json({ error: "Webhook processing failed" });
    }
  };
}
