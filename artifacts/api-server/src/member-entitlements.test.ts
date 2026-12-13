import assert from "node:assert/strict";
import { after, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, iapSubscriptions, pool, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { applyEntitlements, effectiveEntitlement, type IapFacts } from "./member-entitlements.js";
import { ensureMemberEntitlements } from "./startup-migrations.js";

const NOW = new Date("2026-12-13T12:00:00.000Z");
const DAY = 24 * 3_600_000;
const iap = (over: Partial<IapFacts> = {}): IapFacts => ({
  store: "app_store", productId: "member_monthly", entitlementExpiresAt: new Date(NOW.getTime() + 20 * DAY), willRenew: true, billingIssue: false, ...over,
});
const eff = (stripeTier: string | null, stripeStatus: string | null, store: IapFacts | null) => effectiveEntitlement({ stripeTier, stripeStatus, iap: store, now: NOW });

test("no subscription anywhere is Free", () => {
  assert.deepEqual(eff(null, null, null), { tier: "free", source: null, stripeLive: false, iapLive: false, duplicate: false });
});

test("a live Stripe Member subscription is Member from Stripe", () => {
  for (const status of ["active", "trialing", "past_due"]) {
    assert.deepEqual(eff("member", status, null), { tier: "member", source: "stripe", stripeLive: true, iapLive: false, duplicate: false }, status);
  }
});

test("a Stripe subscription that is not paid up grants nothing", () => {
  for (const status of ["incomplete", "incomplete_expired", "canceled", "unpaid", "paused"]) assert.equal(eff("member", status, null).tier, "free", status);
});

test("a store subscription is Member from Apple or Google until its expiry", () => {
  assert.deepEqual(eff(null, null, iap()), { tier: "member", source: "apple", stripeLive: false, iapLive: true, duplicate: false });
  assert.equal(eff("free", null, iap({ store: "play_store" })).source, "google");
  assert.equal(eff(null, null, iap({ entitlementExpiresAt: new Date(NOW.getTime() - 1) })).tier, "free", "expired");
  assert.equal(eff(null, null, iap({ entitlementExpiresAt: null })).tier, "free", "no expiry recorded");
  assert.equal(eff(null, null, iap({ entitlementExpiresAt: NOW })).tier, "free", "expiring this very moment is over");
});

test("a cancelled store subscription keeps Member until the paid period ends", () => {
  assert.equal(eff(null, null, iap({ willRenew: false })).tier, "member");
});

test("both live is one Member plan, kept on the store, and a duplicate", () => {
  assert.deepEqual(eff("member", "active", iap()), { tier: "member", source: "apple", stripeLive: true, iapLive: true, duplicate: true });
  assert.equal(eff("member", "active", iap({ store: "play_store" })).source, "google");
});

test("an expired store subscription does not make the Stripe one a duplicate", () => {
  const result = eff("member", "active", iap({ entitlementExpiresAt: new Date(NOW.getTime() - DAY) }));
  assert.deepEqual([result.tier, result.source, result.duplicate], ["member", "stripe", false]);
});

test("Stripe Pro beats the store's Member and is never a duplicate", () => {
  const result = eff("pro", "active", iap());
  assert.deepEqual([result.tier, result.source, result.duplicate], ["pro", "stripe", false]);
});

// ── Against the database ──────────────────────────────────────────────────────────────────────────────────────────────
const UNIQUE = `entitlements-${Date.now()}`;
const userIds: number[] = [];
let counter = 0;

async function member(fields: Partial<typeof users.$inferInsert> = {}) {
  const n = ++counter;
  const [user] = await db.insert(users).values({
    username: `${UNIQUE}-${n}@example.com`, password: await hashPassword("Entitle!42"), emailVerified: true, handle: `${UNIQUE}h${n}`, referralCode: `${UNIQUE}r${n}`, ...fields,
  }).returning();
  userIds.push(user.id);
  return user.id;
}
const tierOf = async (id: number) => (await db.select({ t: users.subscriptionTier }).from(users).where(eq(users.id, id)))[0].t;

after(async () => {
  try {
    if (userIds.length) {
      await db.delete(iapSubscriptions).where(inArray(iapSubscriptions.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
  } finally {
    await pool.end();
  }
});

test("the migration is safe to run twice", async () => {
  await ensureMemberEntitlements();
  await ensureMemberEntitlements();
});

test("applyEntitlements writes the tier from the store subscription, and back to Free when it ends", async () => {
  const id = await member();
  await db.insert(iapSubscriptions).values({ userId: id, store: "play_store", entitlementExpiresAt: new Date(NOW.getTime() + DAY), willRenew: true });
  const first = await applyEntitlements(id, undefined, NOW);
  assert.deepEqual([first?.tier, first?.source, first?.changed], ["member", "google", true]);
  assert.equal(await tierOf(id), "member");
  assert.equal((await applyEntitlements(id, undefined, NOW))?.changed, false, "nothing to rewrite");

  const later = new Date(NOW.getTime() + 2 * DAY);
  const ended = await applyEntitlements(id, undefined, later);
  assert.deepEqual([ended?.tier, ended?.changed], ["free", true]);
  assert.equal(await tierOf(id), "free");
});

test("a store subscription ending does not take away a live Stripe plan", async () => {
  const id = await member({ stripeTier: "member", stripeSubscriptionStatus: "active", stripeSubscriptionId: "sub_x", subscriptionTier: "member" });
  await db.insert(iapSubscriptions).values({ userId: id, store: "app_store", entitlementExpiresAt: new Date(NOW.getTime() - DAY), willRenew: false });
  const result = await applyEntitlements(id, undefined, NOW);
  assert.deepEqual([result?.tier, result?.source, result?.changed], ["member", "stripe", false]);
});

test("an unknown user is null and writes nothing", async () => {
  assert.equal(await applyEntitlements(2_000_000_000), null);
});
