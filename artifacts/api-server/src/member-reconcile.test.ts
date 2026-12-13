import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, iapSubscriptions, notifications, pool, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { sentMail } from "./mail.js";
import { ensureMemberEntitlements } from "./startup-migrations.js";
import { stripeBlockedByStore } from "./member-entitlements.js";
import { DUPLICATE_NOTIFICATION_TYPE, DUPLICATE_SUBSCRIPTION_MESSAGE, notifyDuplicateSubscription, reconcileMember } from "./member-reconcile.js";

const UNIQUE = `reconcile-${Date.now()}`;
const userIds: number[] = [];
let counter = 0;
const DAY = 24 * 3_600_000;

async function member(fields: Partial<typeof users.$inferInsert> = {}) {
  await ensureMemberEntitlements();
  const n = ++counter;
  const [user] = await db.insert(users).values({
    username: `${UNIQUE}-${n}@example.com`, email: `${UNIQUE}-${n}@example.com`, password: await hashPassword("Reconcile!42"), emailVerified: true,
    handle: `${UNIQUE}h${n}`, referralCode: `${UNIQUE}r${n}`, displayName: "Ada", ...fields,
  }).returning();
  userIds.push(user.id);
  return user.id;
}
const webMember = (over: Partial<typeof users.$inferInsert> = {}) =>
  member({ stripeTier: "member", stripeSubscriptionStatus: "active", stripeSubscriptionId: `sub_${UNIQUE}_${counter + 1}`, subscriptionTier: "member", ...over });
const addStore = (userId: number, over: Partial<typeof iapSubscriptions.$inferInsert> = {}) =>
  db.insert(iapSubscriptions).values({ userId, store: "app_store", entitlementExpiresAt: new Date(Date.now() + 20 * DAY), willRenew: true, ...over });
const tierOf = async (id: number) => (await db.select({ t: users.subscriptionTier }).from(users).where(eq(users.id, id)))[0].t;

/** A Stripe stand-in that keeps one subscription's state, like the real one: after update() the next retrieve() shows it ending. */
function fakeStripe(sub: { id: string; status?: string; cancel_at_period_end?: boolean; missing?: boolean; failUpdate?: boolean }) {
  const state = { status: sub.status ?? "active", cancel_at_period_end: sub.cancel_at_period_end ?? false, cancel_at: null as number | null, metadata: {} as Record<string, string> };
  const calls = { retrieve: [] as string[], update: [] as { id: string; params: any; options: any }[] };
  const stripe = {
    subscriptions: {
      retrieve: async (id: string) => {
        calls.retrieve.push(id);
        if (sub.missing) throw Object.assign(new Error("No such subscription"), { statusCode: 404, code: "resource_missing" });
        return { id, ...state };
      },
      update: async (id: string, params: any, options: any) => {
        calls.update.push({ id, params, options });
        if (sub.failUpdate) throw new Error("Stripe is down");
        state.cancel_at_period_end = params.cancel_at_period_end;
        return { id, ...state };
      },
    },
  };
  return { stripe: stripe as never, calls };
}

after(async () => {
  try {
    if (userIds.length) {
      await db.delete(notifications).where(inArray(notifications.userId, userIds));
      await db.delete(iapSubscriptions).where(inArray(iapSubscriptions.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
  } finally {
    await pool.end();
  }
});

test("both live: the web subscription is set to end at the period end with no proration, the member is told once, and Member stays", async () => {
  const id = await webMember();
  await addStore(id);
  const [{ sub }] = await db.select({ sub: users.stripeSubscriptionId }).from(users).where(eq(users.id, id));
  const { stripe, calls } = fakeStripe({ id: sub! });
  const told: number[] = [];

  const first = await reconcileMember(id, { getStripe: async () => stripe, notifyDuplicate: async (u) => void told.push(u) });
  assert.deepEqual([first?.tier, first?.source, first?.duplicate, first?.duplicateOutcome], ["member", "apple", true, "cancelled"]);
  assert.equal(calls.update.length, 1);
  assert.deepEqual([calls.update[0].id, calls.update[0].params.cancel_at_period_end, calls.update[0].params.proration_behavior], [sub, true, "none"]);
  assert.equal(calls.update[0].params.metadata.endedBecause, "duplicate_store_subscription");
  assert.deepEqual(told, [id]);
  assert.equal(await tierOf(id), "member");

  // The update comes back as another Stripe webhook, and the status screen reconciles too: nothing more happens.
  const again = await reconcileMember(id, { getStripe: async () => stripe, notifyDuplicate: async (u) => void told.push(u) });
  assert.equal(again?.duplicateOutcome, "already_cancelling");
  assert.equal(calls.update.length, 1, "not cancelled twice");
  assert.deepEqual(told, [id], "not told twice");
});

test("two reconciles at once cancel and tell once", async () => {
  const id = await webMember();
  await addStore(id, { store: "play_store" });
  const [{ sub }] = await db.select({ sub: users.stripeSubscriptionId }).from(users).where(eq(users.id, id));
  const { stripe, calls } = fakeStripe({ id: sub! });
  const told: number[] = [];
  const deps = { getStripe: async () => stripe, notifyDuplicate: async (u: number) => void told.push(u) };
  const results = await Promise.all([reconcileMember(id, deps), reconcileMember(id, deps)]);
  assert.deepEqual(results.map((r) => r?.duplicateOutcome).sort(), ["already_cancelling", "cancelled"]);
  assert.equal(calls.update.length, 1);
  assert.equal(told.length, 1);
});

test("a web subscription alone, or a store one alone, is left alone and Stripe is never called", async () => {
  const web = await webMember();
  const store = await member();
  await addStore(store);
  const { stripe, calls } = fakeStripe({ id: "sub_unused" });
  const deps = { getStripe: async () => stripe, notifyDuplicate: async () => assert.fail("nobody to tell") };
  assert.equal((await reconcileMember(web, deps))?.duplicateOutcome, "none");
  assert.equal((await reconcileMember(store, deps))?.duplicateOutcome, "none");
  assert.equal(await tierOf(store), "member");
  assert.deepEqual([calls.retrieve.length, calls.update.length], [0, 0]);
});

test("a store subscription that has expired does not end the web one", async () => {
  const id = await webMember();
  await addStore(id, { entitlementExpiresAt: new Date(Date.now() - DAY), willRenew: false });
  const { stripe, calls } = fakeStripe({ id: "sub_unused" });
  const result = await reconcileMember(id, { getStripe: async () => stripe });
  assert.deepEqual([result?.duplicateOutcome, result?.source, calls.update.length], ["none", "stripe", 0]);
});

test("a Stripe Pro subscription is never ended for a store Member subscription", async () => {
  const id = await webMember({ stripeTier: "pro", subscriptionTier: "pro" });
  await addStore(id);
  const { stripe, calls } = fakeStripe({ id: "sub_unused" });
  const result = await reconcileMember(id, { getStripe: async () => stripe });
  assert.deepEqual([result?.tier, result?.duplicateOutcome, calls.update.length], ["pro", "none", 0]);
});

test("Stripe failing leaves the plan written, reports failed and does not throw", async () => {
  const id = await webMember();
  await addStore(id);
  const [{ sub }] = await db.select({ sub: users.stripeSubscriptionId }).from(users).where(eq(users.id, id));
  const { stripe } = fakeStripe({ id: sub!, failUpdate: true });
  const result = await reconcileMember(id, { getStripe: async () => stripe, notifyDuplicate: async () => assert.fail("not told when nothing was cancelled") });
  assert.deepEqual([result?.tier, result?.duplicateOutcome], ["member", "failed"]);
  const none = await reconcileMember(id, { getStripe: async () => { throw new Error("no key"); } });
  assert.equal(none?.duplicateOutcome, "failed");
});

test("a web subscription Stripe no longer has is reported gone, not cancelled", async () => {
  const id = await webMember();
  await addStore(id);
  const [{ sub }] = await db.select({ sub: users.stripeSubscriptionId }).from(users).where(eq(users.id, id));
  const { stripe, calls } = fakeStripe({ id: sub!, missing: true });
  const result = await reconcileMember(id, { getStripe: async () => stripe, notifyDuplicate: async () => assert.fail("nothing was cancelled") });
  assert.deepEqual([result?.duplicateOutcome, calls.update.length], ["gone", 0]);
});

test("the member is told in the app and by email with the exact wording, and not twice in the app", async () => {
  const id = await member();
  const email = `${UNIQUE}-${counter}@example.com`;
  sentMail.length = 0;
  await notifyDuplicateSubscription(id);
  await notifyDuplicateSubscription(id);
  const rows = await db.select().from(notifications).where(eq(notifications.userId, id));
  assert.equal(rows.length, 1, "one unread notice");
  assert.deepEqual([rows[0].type, rows[0].message], [DUPLICATE_NOTIFICATION_TYPE, DUPLICATE_SUBSCRIPTION_MESSAGE]);
  assert.equal(DUPLICATE_SUBSCRIPTION_MESSAGE, "You were subscribed twice. We've cancelled your web subscription at the end of its current month. Nothing else to do.");
  const mail = sentMail.filter((m) => String(m.to) === email);
  assert.equal(mail.length, 2, "an email each time it is called");
  assert.ok(mail[0].text?.includes(DUPLICATE_SUBSCRIPTION_MESSAGE));
});

test("a web subscription cannot be started while a store subscription is live", async () => {
  const id = await member();
  assert.equal(await stripeBlockedByStore(id), null);
  await addStore(id, { store: "play_store" });
  const blocked = await stripeBlockedByStore(id);
  assert.deepEqual([blocked?.status, blocked?.body.code, blocked?.body.source], [409, "ALREADY_SUBSCRIBED", "google"]);
  assert.equal(await stripeBlockedByStore(id, undefined, new Date(Date.now() + 40 * DAY)), null, "once it has ended, the web is open again");
});

// ── The Stripe code paths no longer wipe a store plan ──────────────────────────────────────────────────────────────────
import Stripe from "stripe";
import { dbUpgradeStore, syncSubscriptionWithStripe } from "./subscription-upgrade.js";
import { subscriptionWebhookHandler } from "./subscription-webhook.js";

const stripeRow = async (id: number) => (await db.select({ tier: users.subscriptionTier, stripeTier: users.stripeTier, status: users.stripeSubscriptionStatus, sub: users.stripeSubscriptionId }).from(users).where(eq(users.id, id)))[0];

test("the Stripe store writes the Stripe tier and keeps the store plan: a cancelled web subscription leaves a store Member as Member", async () => {
  const id = await member({ stripeTier: "member", stripeSubscriptionStatus: "active", stripeSubscriptionId: "sub_a", subscriptionTier: "member" });
  await addStore(id);
  await dbUpgradeStore.setSubscription(id, { subscriptionTier: "free", stripeSubscriptionId: null, stripeSubscriptionStatus: "canceled" });
  assert.deepEqual(await stripeRow(id), { tier: "member", stripeTier: "free", status: "canceled", sub: null });
});

test("a Stripe-only member whose web subscription is cancelled goes to Free", async () => {
  const id = await webMember();
  await dbUpgradeStore.setSubscription(id, { subscriptionTier: "free", stripeSubscriptionId: null, stripeSubscriptionStatus: "canceled" });
  assert.equal((await stripeRow(id)).tier, "free");
});

test("the sync with Stripe compares the Stripe tier, so a store-only member costs no Stripe call and keeps Member", async () => {
  const id = await member({ subscriptionTier: "member" });
  await addStore(id);
  const stripe = { subscriptions: { list: async () => assert.fail("no Stripe call for a store-only member"), retrieve: async () => assert.fail("no") } } as never;
  const synced = await syncSubscriptionWithStripe(stripe, dbUpgradeStore, id);
  assert.equal(synced?.subscriptionTier, "free", "what Stripe has: nothing");
  assert.equal((await stripeRow(id)).tier, "member", "the stored plan is not touched");
});

test("the Stripe webhook for a cancelled subscription keeps a live store plan", async () => {
  const id = await member({ stripeCustomerId: `cus_${UNIQUE}`, stripeTier: "member", stripeSubscriptionStatus: "active", stripeSubscriptionId: "sub_w", subscriptionTier: "member" });
  await addStore(id, { store: "play_store" });
  const stripeLib = new Stripe("sk_test_dummy");
  const body = Buffer.from(JSON.stringify({ id: "evt_1", object: "event", type: "customer.subscription.deleted", data: { object: { id: "sub_w", object: "subscription", customer: `cus_${UNIQUE}`, status: "canceled" } } }));
  const header = stripeLib.webhooks.generateTestHeaderString({ payload: body.toString(), secret: "whsec_t" });
  const handler = subscriptionWebhookHandler({ getSecret: () => "whsec_t", getStripe: async () => ({ webhooks: stripeLib.webhooks, prices: {} as never }) });
  let status = 0;
  const res: any = { status: (c: number) => ((status = c), res), json: () => res };
  await handler({ headers: { "stripe-signature": header }, body } as never, res);
  assert.notEqual(status, 400);
  assert.deepEqual(await stripeRow(id), { tier: "member", stripeTier: "free", status: "canceled", sub: null });
});
