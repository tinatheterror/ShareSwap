import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { db, notifications, userAchievements, pool, reputationActivities, shareCoinsTransactions, users, verifications } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";

// The Verified badge is users.isVerified: an approved ID AND a card on file.
const unique = `verified-badge-${Date.now()}`;
const PASSWORD = "VerifiedBadge!42";
let server: Awaited<ReturnType<typeof startApp>>;
const ids: Record<string, number> = {};
const clients: Record<string, Client> = {};

before(async () => {
  const password = await hashPassword(PASSWORD);
  const names = ["nocard", "withcard", "viewer"];
  const created = await db.insert(users).values(names.map((n) => ({ username: `${unique}-${n}`, password, emailVerified: true }))).returning();
  names.forEach((n, i) => (ids[n] = created[i].id));
  await db.update(users).set({ stripePaymentMethodId: "pm_test_card" }).where(eq(users.id, ids.withcard));
  for (const n of ["nocard", "withcard"]) {
    await db.insert(verifications).values({ userId: ids[n], status: "pending", idNumber: "x", personaInquiryId: `inq_${unique}_${n}`, personaStatus: "created" } as any);
  }
  server = await startApp();
  for (const n of names) {
    const c = new Client(server.baseUrl);
    assert.equal((await c.post("/api/login", { username: `${unique}-${n}`, password: PASSWORD })).status, 200);
    await c.fetchCsrfToken();
    clients[n] = c;
  }
});

after(async () => {
  try {
    const all = Object.values(ids);
    await db.delete(userAchievements).where(inArray(userAchievements.userId, all));
    await db.delete(notifications).where(inArray(notifications.userId, all));
    await db.delete(reputationActivities).where(inArray(reputationActivities.userId, all));
    await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, all));
    await db.delete(verifications).where(inArray(verifications.userId, all));
    await db.delete(users).where(inArray(users.id, all));
  } finally {
    await server.close();
    await pool.end();
  }
});

async function approveWithPersona(who: string) {
  process.env.PERSONA_API_KEY = "persona_test_key";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (url.includes("api.withpersona.com")) return new Response(JSON.stringify({ data: { attributes: { status: "approved", nameFirst: "Test", nameLast: who } } }), { status: 200, headers: { "content-type": "application/json" } });
    return realFetch(input, init);
  }) as typeof fetch;
  try {
    assert.equal((await clients[who].post("/api/persona/inquiry-complete", { inquiryId: `inq_${unique}_${who}` })).status, 200);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.PERSONA_API_KEY;
  }
}
const badge = async (who: string) => {
  const body = (await (await clients.viewer.get(`/api/users/${ids[who]}/public-profile`)).json()) as any;
  return body.isVerified ?? body.user?.isVerified;
};

test("an approved ID without a card gets no badge: isVerified stays false and the public profile shows none", async () => {
  await approveWithPersona("nocard");
  const [row] = await db.select({ isVerified: users.isVerified }).from(users).where(eq(users.id, ids.nocard));
  assert.equal(row.isVerified, false);
  assert.equal(await badge("nocard"), false);
  const status = (await (await clients.nocard.get("/api/verification-status")).json()) as any;
  assert.equal(status.status, "verified", "the ID itself is approved");
  const me = (await (await clients.nocard.get("/api/user")).json()) as any;
  assert.deepEqual([me.isVerified, me.canBorrow, me.canRent], [false, false, false]);
});

test("an approved ID with a card on file gets the badge, and can borrow and rent", async () => {
  await approveWithPersona("withcard");
  const [row] = await db.select({ isVerified: users.isVerified }).from(users).where(eq(users.id, ids.withcard));
  assert.equal(row.isVerified, true);
  assert.equal(await badge("withcard"), true);
  const me = (await (await clients.withcard.get("/api/user")).json()) as any;
  assert.deepEqual([me.isVerified, me.canBorrow, me.canRent], [true, true, true]);
});

// ── The reward: nothing for one half, everything once for both ───────────────────────────────────────────────────────────────────
const ledger = async (who: string) => {
  const [u] = await db.select({ coins: users.shareCoins, score: users.trustScore, isVerified: users.isVerified }).from(users).where(eq(users.id, ids[who]));
  const coins = await db.select().from(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, ids[who]));
  const activities = await db.select().from(reputationActivities).where(eq(reputationActivities.userId, ids[who]));
  const notes = await db.select().from(notifications).where(eq(notifications.userId, ids[who]));
  return { user: u, coins: coins.filter((c) => c.description === "Profile Verification Bonus").length, activities: activities.filter((a) => a.activityType === "VERIFICATION_APPROVED").length, notes: notes.map((n) => n.type).sort() };
};

test("an approved ID alone pays no reward and sends no notification", async () => {
  const l = await ledger("nocard");
  assert.deepEqual([l.user.isVerified, l.coins, l.activities, l.notes], [false, 0, 0, []]);
});

test("an approved ID plus a card pays the badge, +5 ShareCoins, the trust boost and the notifications once", async () => {
  const l = await ledger("withcard");
  // The achievements check that follows the reward adds its own badge notification (the "verified member" achievement).
  assert.deepEqual([l.user.isVerified, l.coins, l.activities, l.notes], [true, 1, 1, ["badge_earned", "level_up", "sharecoin_earned"]]);
  assert.ok(Number(l.user.coins) >= 5, "the +5 (the achievement can add a little more)");
  assert.equal(Number(l.user.score), 50);
  // The boost reaches Neighbour: its bonus is paid, with a level-up notice of its own beside the verification notice.
  const notes = await db.select().from(notifications).where(eq(notifications.userId, ids.withcard));
  assert.equal(notes.find((n) => n.type === "sharecoin_earned")?.message, "You're verified! +5 ShareCoins and +50 Trust Score.");
  assert.equal(notes.find((n) => n.type === "level_up")?.message, "You're now a Neighbour! +5 ShareCoins.");
  const bonus = await db.select().from(shareCoinsTransactions).where(and(eq(shareCoinsTransactions.userId, ids.withcard), eq(shareCoinsTransactions.description, "Level Up Bonus — Neighbour")));
  assert.equal(bonus.length, 1);
});

test("a card saved after the ID completes verification and pays once; saving again, or removing and re-adding the card, pays nothing more", async () => {
  const { completeVerificationIfReady } = await import("./verification-completion.js");
  assert.deepEqual(await completeVerificationIfReady(ids.nocard), { verified: false, rewarded: false }, "no card yet");
  await db.update(users).set({ stripePaymentMethodId: "pm_test_card_2" }).where(eq(users.id, ids.nocard));
  assert.deepEqual(await completeVerificationIfReady(ids.nocard), { verified: true, rewarded: true });
  assert.deepEqual(await completeVerificationIfReady(ids.nocard), { verified: true, rewarded: false });
  let l = await ledger("nocard");
  assert.deepEqual([l.user.isVerified, l.coins, l.activities, l.notes], [true, 1, 1, ["level_up", "sharecoin_earned"]]);
  assert.equal(Number(l.user.coins), 10, "+5 verification and +5 Neighbour");
  assert.equal(Number(l.user.score), 50);

  await db.update(users).set({ stripePaymentMethodId: null, isVerified: false }).where(eq(users.id, ids.nocard));
  await db.update(users).set({ stripePaymentMethodId: "pm_test_card_3" }).where(eq(users.id, ids.nocard));
  assert.deepEqual(await completeVerificationIfReady(ids.nocard), { verified: true, rewarded: false });
  l = await ledger("nocard");
  assert.deepEqual([l.user.isVerified, l.coins, l.activities], [true, 1, 1]);
  assert.equal(Number(l.user.coins), 10, "+5 verification and +5 Neighbour");
});

test("two requests finishing the second half at once pay once", async () => {
  const { completeVerificationIfReady } = await import("./verification-completion.js");
  const [row] = await db.insert(users).values({ username: `${unique}-race`, password: "x", emailVerified: true, stripePaymentMethodId: "pm_race" } as any).returning();
  ids.race = row.id;
  await db.insert(verifications).values({ userId: row.id, status: "approved", idNumber: "x", personaStatus: "approved" } as any);
  const results = await Promise.all([completeVerificationIfReady(row.id), completeVerificationIfReady(row.id), completeVerificationIfReady(row.id)]);
  assert.equal(results.filter((r) => r.rewarded).length, 1);
  assert.equal((await ledger("race")).coins, 1);
});

test("a card past its expiry month switches the badge off everywhere at once, before the daily sweep has run; a valid card brings it back", async () => {
  await db.update(users).set({ paymentMethodExpMonth: 1, paymentMethodExpYear: 2020 }).where(eq(users.id, ids.withcard));
  const me = (await (await clients.withcard.get("/api/user")).json()) as any;
  assert.deepEqual([me.isVerified, me.paymentVerified, me.canBorrow, me.canRent, me.missing], [false, false, false, false, ["card"]]);
  assert.equal(await badge("withcard"), false, "the public profile");
  const nudge = (await (await clients.withcard.get("/api/verification-nudge-status")).json()) as any;
  assert.equal(nudge.isVerified, false);

  await db.update(users).set({ paymentMethodExpMonth: 12, paymentMethodExpYear: 2099 }).where(eq(users.id, ids.withcard));
  const back = (await (await clients.withcard.get("/api/user")).json()) as any;
  assert.deepEqual([back.isVerified, back.canBorrow, back.canRent], [true, true, true]);
  assert.equal(await badge("withcard"), true);
});
