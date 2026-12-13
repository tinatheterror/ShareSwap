import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, iapSubscriptions, notifications, pool, users } from "@workspace/db";
import app from "./app.js";
import { registerRoutes } from "./routes/routes.js";
import { hashPassword } from "./auth.js";
import { ensureJobSwitchesTable, ensureMemberEntitlements, ensureScheduledJobRunsTable } from "./startup-migrations.js";
import { REVENUECAT_WEBHOOK_PATH, isServerToServerPath } from "./server-to-server-routes.js";
import { finalizeDeletion, DeletionError, type DeletionDeps } from "./account-deletion/service.js";
import { getDeletionEligibility } from "./account-deletion/eligibility.js";
import {
  createRevenueCatClient, createRevenueCatCleanup, factsFromSubscriber, memberIdsOfEvent, refreshStoreSubscription, revenueCatBootWarnings,
  syncMemberFromRevenueCat, webhookAuthorized, type RevenueCatClient, type RevenueCatSubscriberResponse,
} from "./revenuecat.js";

const DAY = 24 * 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** A subscriber record shaped like RevenueCat's GET /v1/subscribers answer. */
function subscriber(over: { store?: string; expires?: string | null; grace?: string | null; unsubscribed?: boolean; billingIssue?: boolean; entitlement?: boolean } = {}): RevenueCatSubscriberResponse {
  const product = "shareswap_member_monthly";
  return {
    subscriber: {
      entitlements: over.entitlement === false ? {} : { member: { product_identifier: product, expires_date: over.expires === undefined ? iso(Date.now() + 20 * DAY) : over.expires, grace_period_expires_date: over.grace ?? null } },
      subscriptions: {
        [product]: {
          store: over.store ?? "app_store", expires_date: over.expires ?? null,
          unsubscribe_detected_at: over.unsubscribed ? iso(Date.now() - DAY) : null, billing_issues_detected_at: over.billingIssue ? iso(Date.now() - DAY) : null,
        },
      },
    },
  };
}

// ── Pure parts ──────────────────────────────────────────────────────────────────────────────────────────────────────────
test("factsFromSubscriber reads the Member entitlement and its store", () => {
  const apple = factsFromSubscriber(subscriber());
  assert.deepEqual([apple?.store, apple?.productId, apple?.willRenew, apple?.billingIssue], ["app_store", "shareswap_member_monthly", true, false]);
  assert.equal(factsFromSubscriber(subscriber({ store: "play_store" }))?.store, "play_store");
});

test("factsFromSubscriber: cancelled-but-paid is not renewing, a billing issue is flagged, grace extends the entitlement", () => {
  assert.equal(factsFromSubscriber(subscriber({ unsubscribed: true }))?.willRenew, false);
  const billing = factsFromSubscriber(subscriber({ billingIssue: true }));
  assert.deepEqual([billing?.billingIssue, billing?.willRenew], [true, false]);
  const expires = Date.now() - DAY;
  const grace = factsFromSubscriber(subscriber({ expires: iso(expires), grace: iso(expires + 16 * DAY), billingIssue: true }));
  assert.equal(grace?.entitlementExpiresAt?.getTime(), expires + 16 * DAY);
});

test("factsFromSubscriber ignores everything that is not an App Store or Play Store Member subscription", () => {
  assert.equal(factsFromSubscriber(null), null);
  assert.equal(factsFromSubscriber({}), null);
  assert.equal(factsFromSubscriber(subscriber({ entitlement: false })), null);
  assert.equal(factsFromSubscriber(subscriber({ store: "promotional" })), null, "a promotional grant");
  assert.equal(factsFromSubscriber(subscriber({ store: "stripe" })), null);
  assert.equal(factsFromSubscriber(subscriber({ expires: null }))?.entitlementExpiresAt, null, "a never-expiring entitlement is carried as no expiry, which grants nothing");
});

test("memberIdsOfEvent takes our numeric ids, both sides of a transfer, and nothing anonymous", () => {
  assert.deepEqual(memberIdsOfEvent({ app_user_id: "42", original_app_user_id: "42" }), [42]);
  assert.deepEqual(memberIdsOfEvent({ app_user_id: "$RCAnonymousID:abc", original_app_user_id: "$RCAnonymousID:abc" }), []);
  assert.deepEqual(memberIdsOfEvent({ app_user_id: "7", transferred_from: ["7"], transferred_to: ["9", "$RCAnonymousID:x"] }).sort(), [7, 9]);
  assert.deepEqual(memberIdsOfEvent({ app_user_id: "0042; DROP TABLE users" }), []);
  assert.deepEqual(memberIdsOfEvent({ app_user_id: 42 }), [], "must be a string");
});

test("webhookAuthorized accepts the secret bare or as a Bearer token, and nothing else", () => {
  assert.equal(webhookAuthorized("s3cret", "s3cret"), true);
  assert.equal(webhookAuthorized("Bearer s3cret", "s3cret"), true);
  assert.equal(webhookAuthorized("s3cre", "s3cret"), false);
  assert.equal(webhookAuthorized(undefined, "s3cret"), false);
  assert.equal(webhookAuthorized("", ""), false, "an empty secret authorizes nothing");
  assert.equal(webhookAuthorized("anything", undefined), false);
});

test("boot warnings name the missing variables, never a value", () => {
  assert.equal(revenueCatBootWarnings({ REVENUECAT_WEBHOOK_AUTH: "x", REVENUECAT_SECRET_KEY: "y" }).length, 0);
  const warning = revenueCatBootWarnings({ REVENUECAT_SECRET_KEY: "sk_secret_value" }).join(" ");
  assert.ok(warning.includes("REVENUECAT_WEBHOOK_AUTH") && !warning.includes("sk_secret_value"));
});

test("the REST client sends the secret key, reads a subscriber, treats 404 as none, and fails on other errors", async () => {
  const seen: { url: string; method?: string; auth?: string }[] = [];
  const respond = (status: number, body: unknown = {}) => (async (url: string, init: RequestInit) => {
    seen.push({ url, method: init.method, auth: (init.headers as Record<string, string>).Authorization });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  const env = { REVENUECAT_SECRET_KEY: "sk_abc" };
  const ok = createRevenueCatClient(env, respond(200, subscriber()));
  assert.ok((await ok.getSubscriber("42"))?.subscriber);
  assert.deepEqual(seen[0], { url: "https://api.revenuecat.com/v1/subscribers/42", method: "GET", auth: "Bearer sk_abc" });
  assert.equal(await createRevenueCatClient(env, respond(404)).getSubscriber("42"), null);
  await assert.rejects(createRevenueCatClient(env, respond(500)).getSubscriber("42"), /500/);
  await createRevenueCatClient(env, respond(404)).deleteSubscriber("42");
  await assert.rejects(createRevenueCatClient(env, respond(500)).deleteSubscriber("42"), /500/);
  await assert.rejects(createRevenueCatClient({}, respond(200)).getSubscriber("42"), /REVENUECAT_SECRET_KEY/);
});

test("the cleanup does nothing until the key is set, then deletes the subscriber", async () => {
  const deleted: string[] = [];
  const client: RevenueCatClient = { getSubscriber: async () => null, deleteSubscriber: async (id) => void deleted.push(id) };
  await createRevenueCatCleanup({}, client)(5);
  assert.deepEqual(deleted, []);
  await createRevenueCatCleanup({ REVENUECAT_SECRET_KEY: "sk_x" }, client)(5);
  assert.deepEqual(deleted, ["5"]);
});

test("the webhook path is server-to-server (no CSRF, no per-IP limit)", () => {
  assert.equal(isServerToServerPath(REVENUECAT_WEBHOOK_PATH), true);
  assert.equal(isServerToServerPath("/api/revenuecat/webhook/"), true);
});

// ── Through the whole app, against the database ──────────────────────────────────────────────────────────────────────────
const SECRET = "rc_webhook_test_secret";
const UNIQUE = `rc-${Date.now()}`;
const userIds: number[] = [];
let counter = 0;
let baseUrl: string;
let closeServer: () => Promise<void>;
/** What RevenueCat "says" about each member id; the test sets it before posting an event. */
const world = new Map<string, RevenueCatSubscriberResponse | null>();
const reads: string[] = [];
let failReads = false;
const stripeUpdates: { id: string; params: any }[] = [];
let stripeSubscription = { status: "active", cancel_at_period_end: false, cancel_at: null as number | null, metadata: {} };

async function member(fields: Partial<typeof users.$inferInsert> = {}) {
  const n = ++counter;
  const [user] = await db.insert(users).values({
    username: `${UNIQUE}-${n}@example.com`, email: `${UNIQUE}-${n}@example.com`, password: await hashPassword("Revenue!42"), emailVerified: true,
    handle: `${UNIQUE}h${n}`, referralCode: `${UNIQUE}r${n}`, displayName: "Ada", ...fields,
  }).returning();
  userIds.push(user.id);
  return user.id;
}
const tierOf = async (id: number) => (await db.select({ t: users.subscriptionTier }).from(users).where(eq(users.id, id)))[0].t;
const rowOf = async (id: number) => (await db.select().from(iapSubscriptions).where(eq(iapSubscriptions.userId, id)))[0];

const fakeClient: RevenueCatClient = {
  getSubscriber: async (id) => {
    reads.push(id);
    if (failReads) throw new Error("RevenueCat is down");
    return world.get(id) ?? null;
  },
  deleteSubscriber: async () => {},
};

before(async () => {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensureMemberEntitlements();
  const server = registerRoutes(app, {
    startBackgroundJobs: false,
    revenueCat: {
      getSecret: () => SECRET,
      client: fakeClient,
      reconcile: {
        notifyDuplicate: async () => {},
        getStripe: async () => ({
          subscriptions: {
            retrieve: async (id: string) => ({ id, ...stripeSubscription }),
            update: async (id: string, params: any) => { stripeUpdates.push({ id, params }); stripeSubscription = { ...stripeSubscription, cancel_at_period_end: true }; return {}; },
          },
        }) as never,
      },
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  baseUrl = `http://127.0.0.1:${address.port}`;
  closeServer = () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
});

after(async () => {
  try {
    await closeServer?.();
    if (userIds.length) {
      await db.delete(notifications).where(inArray(notifications.userId, userIds));
      await db.delete(iapSubscriptions).where(inArray(iapSubscriptions.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
  } finally {
    await pool.end();
  }
});

const post = (body: unknown, authorization: string | null = SECRET) =>
  fetch(`${baseUrl}${REVENUECAT_WEBHOOK_PATH}`, { method: "POST", headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) }, body: JSON.stringify(body) });
const event = (type: string, appUserId: string, extra: Record<string, unknown> = {}) => ({ api_version: "1.0", event: { id: `evt_${type}_${appUserId}_${Date.now()}`, type, app_user_id: appUserId, original_app_user_id: appUserId, ...extra } });

test("the webhook refuses a missing or wrong Authorization header and reads nothing", async () => {
  const id = await member();
  world.set(String(id), subscriber());
  reads.length = 0;
  assert.equal((await post(event("INITIAL_PURCHASE", String(id)), null)).status, 401);
  assert.equal((await post(event("INITIAL_PURCHASE", String(id)), "wrong")).status, 401);
  assert.deepEqual(reads, []);
  assert.equal(await tierOf(id), "free");
});

test("a purchase makes the member a Member from Apple, with no cookie, CSRF token or Origin", async () => {
  const id = await member();
  world.set(String(id), subscriber());
  const res = await post(event("INITIAL_PURCHASE", String(id)));
  assert.equal(res.status, 200);
  assert.equal(await tierOf(id), "member");
  const row = await rowOf(id);
  assert.deepEqual([row.store, row.willRenew, row.productId], ["app_store", true, "shareswap_member_monthly"]);
});

test("the event is only a nudge: what RevenueCat holds decides, whatever the event type says", async () => {
  const id = await member();
  world.set(String(id), null);
  assert.equal((await post(event("INITIAL_PURCHASE", String(id)))).status, 200);
  assert.equal(await tierOf(id), "free", "a purchase event for a member RevenueCat has nothing for grants nothing");
  assert.equal(await rowOf(id), undefined);
});

test("cancelling keeps Member until the end; expiry (or a refund) takes it away", async () => {
  const id = await member();
  world.set(String(id), subscriber({ store: "play_store" }));
  await post(event("INITIAL_PURCHASE", String(id)));
  world.set(String(id), subscriber({ store: "play_store", unsubscribed: true }));
  await post(event("CANCELLATION", String(id)));
  assert.deepEqual([await tierOf(id), (await rowOf(id)).willRenew, (await rowOf(id)).store], ["member", false, "play_store"]);
  world.set(String(id), subscriber({ store: "play_store", expires: iso(Date.now() - 1000), unsubscribed: true }));
  await post(event("EXPIRATION", String(id)));
  assert.equal(await tierOf(id), "free");
  world.set(String(id), subscriber({ entitlement: false }));
  await post(event("EXPIRATION", String(id)));
  assert.equal(await tierOf(id), "free");
  assert.equal((await rowOf(id)).entitlementExpiresAt, null);
});

test("a replayed or late event changes nothing it should not", async () => {
  const id = await member();
  world.set(String(id), subscriber());
  const purchase = event("INITIAL_PURCHASE", String(id));
  await post(purchase);
  await post(purchase);
  await post(event("RENEWAL", String(id)));
  assert.equal(await tierOf(id), "member");
  world.set(String(id), subscriber({ entitlement: false }));
  await post(purchase); // the purchase event arrives again after the subscription ended
  assert.equal(await tierOf(id), "free", "the stale event cannot bring the plan back");
});

test("a transfer moves the plan from one member to the other", async () => {
  const from = await member();
  const to = await member();
  world.set(String(from), subscriber());
  await post(event("INITIAL_PURCHASE", String(from)));
  assert.equal(await tierOf(from), "member");
  world.set(String(from), subscriber({ entitlement: false }));
  world.set(String(to), subscriber());
  assert.equal((await post(event("TRANSFER", String(to), { transferred_from: [String(from)], transferred_to: [String(to)] }))).status, 200);
  assert.deepEqual([await tierOf(from), await tierOf(to)], ["free", "member"]);
});

test("anonymous ids, unknown members and the dashboard's test event are acknowledged and ignored", async () => {
  reads.length = 0;
  assert.equal((await post(event("INITIAL_PURCHASE", "$RCAnonymousID:abc"))).status, 200);
  assert.equal((await post(event("INITIAL_PURCHASE", "2000000000"))).status, 200);
  assert.equal((await post({ api_version: "1.0", event: { type: "TEST", app_user_id: "1" } })).status, 200);
  assert.deepEqual(reads, [], "nothing was read from RevenueCat");
  assert.equal((await post({ nothing: true })).status, 400);
});

test("when RevenueCat cannot be reached the webhook answers 500 so it is sent again, and changes nothing", async () => {
  const id = await member();
  world.set(String(id), subscriber());
  failReads = true;
  try {
    assert.equal((await post(event("INITIAL_PURCHASE", String(id)))).status, 500);
  } finally {
    failReads = false;
  }
  assert.equal(await tierOf(id), "free");
  assert.equal((await post(event("INITIAL_PURCHASE", String(id)))).status, 200);
  assert.equal(await tierOf(id), "member");
});

test("a store purchase by a member with a live web subscription ends the web one at its period end", async () => {
  const id = await member({ stripeTier: "member", stripeSubscriptionStatus: "active", stripeSubscriptionId: "sub_web_1", subscriptionTier: "member" });
  world.set(String(id), subscriber());
  stripeUpdates.length = 0;
  stripeSubscription = { status: "active", cancel_at_period_end: false, cancel_at: null, metadata: {} };
  assert.equal((await post(event("INITIAL_PURCHASE", String(id)))).status, 200);
  assert.deepEqual(stripeUpdates.map((u) => [u.id, u.params.cancel_at_period_end, u.params.proration_behavior]), [["sub_web_1", true, "none"]]);
  assert.equal(await tierOf(id), "member");
  await post(event("RENEWAL", String(id)));
  assert.equal(stripeUpdates.length, 1, "once");
});

test("syncMemberFromRevenueCat and the throttled refresh", async () => {
  const id = await member();
  assert.deepEqual(await syncMemberFromRevenueCat(2_000_000_000, { client: fakeClient }), { synced: false, reason: "unknown_user" });
  // A member with no store row costs no RevenueCat call on a refresh.
  reads.length = 0;
  await refreshStoreSubscription(id, { client: fakeClient, minIntervalMs: 0 });
  assert.deepEqual(reads, []);
  world.set(String(id), subscriber());
  await syncMemberFromRevenueCat(id, { client: fakeClient });
  reads.length = 0;
  let clock = 1_000_000;
  await refreshStoreSubscription(id, { client: fakeClient, now: () => clock });
  await refreshStoreSubscription(id, { client: fakeClient, now: () => clock + 1000 });
  assert.equal(reads.length, 1, "twice within a minute is one read");
  clock += 61_000;
  await refreshStoreSubscription(id, { client: fakeClient, now: () => clock });
  assert.equal(reads.length, 2);
  failReads = true;
  try {
    await refreshStoreSubscription(id, { client: fakeClient, now: () => clock + 120_000 });
  } finally {
    failReads = false;
  }
});

// ── Account deletion ────────────────────────────────────────────────────────────────────────────────────────────────────
const baseDeps: DeletionDeps = { stripeCleanup: async () => {}, sendDeletedEmail: async () => {}, removeUpload: async () => {} };
const pendingDeletion = (fields: Partial<typeof users.$inferInsert> = {}) =>
  member({ accountStatus: "pending_deletion", deletionRequestedAt: new Date(Date.now() - 20 * DAY), ...fields });

test("the deletion screen is told about a live store subscription, and not about an ended one", async () => {
  const id = await member();
  assert.equal((await getDeletionEligibility(id)).willEnd.storeSubscription, null);
  world.set(String(id), subscriber({ store: "play_store" }));
  await syncMemberFromRevenueCat(id, { client: fakeClient });
  assert.equal((await getDeletionEligibility(id)).willEnd.storeSubscription, "google");
  await db.update(iapSubscriptions).set({ entitlementExpiresAt: new Date(Date.now() - DAY) }).where(eq(iapSubscriptions.userId, id));
  assert.equal((await getDeletionEligibility(id)).willEnd.storeSubscription, null);
});

test("deleting an account removes its RevenueCat subscriber and store row", async () => {
  const id = await pendingDeletion();
  world.set(String(id), subscriber());
  await syncMemberFromRevenueCat(id, { client: fakeClient });
  const deleted: number[] = [];
  await finalizeDeletion(id, { ...baseDeps, revenueCatCleanup: async (u) => void deleted.push(u) });
  assert.deepEqual(deleted, [id]);
  assert.equal(await rowOf(id), undefined);
  const [user] = await db.select().from(users).where(eq(users.id, id));
  assert.deepEqual([user.accountStatus, user.subscriptionTier, user.stripeTier], ["deleted", "free", "free"]);
});

test("if RevenueCat cannot be reached the deletion waits and is retried, with the account still intact", async () => {
  const id = await pendingDeletion();
  await assert.rejects(
    finalizeDeletion(id, { ...baseDeps, revenueCatCleanup: async () => { throw new Error("down"); } }),
    (error: unknown) => error instanceof DeletionError && error.code === "revenuecat_pending" && error.status === 503,
  );
  const [user] = await db.select().from(users).where(eq(users.id, id));
  assert.equal(user.accountStatus, "pending_deletion");
});
