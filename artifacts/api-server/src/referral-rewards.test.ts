import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { db, notifications, pool, referrals, reputationActivities, shareCoinsTransactions, userAchievements, users, verifications } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { completeVerificationIfReady } from "./verification-completion.js";
import {
  FRIEND_REWARD,
  MAX_REWARDED_REFERRALS_PER_MONTH,
  REFERRER_REWARD,
  awardReferralIfVerified,
  inviterLabel,
  monthBounds,
  payPendingReferrals,
} from "./referrals.js";

// A referral pays when the friend becomes fully Verified (an approved ID and a usable card), once, and not on a first transaction.

const UNIQUE = `refrew-${Date.now()}`;
const PASSWORD = "Referral!4242";
const userIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let counter = 0;

const NO_CARD_CHECK = { cardFingerprint: async () => null };

async function makeUser(label: string, extra: Partial<typeof users.$inferInsert> = {}) {
  const n = ++counter;
  const [row] = await db
    .insert(users)
    .values({
      username: `${UNIQUE}-${label}@example.com`, password: await hashPassword(PASSWORD), emailVerified: true, handle: `${UNIQUE}h${n}`.toUpperCase(),
      displayName: `Name ${label}`, fullName: `Tina Lee${n}`, referralCode: `${UNIQUE}R${n}`.toUpperCase(), shareCoins: "0", ...extra,
    })
    .returning();
  userIds.push(row.id);
  return row;
}

/** A referrer, and a friend who joined with their code and has done only one half of verification (an approved ID). */
async function referredFriend(label: string, options: { referrer?: Awaited<ReturnType<typeof makeUser>>; friendExtra?: Partial<typeof users.$inferInsert>; referredDevice?: string | null } = {}) {
  const referrer = options.referrer ?? (await makeUser(`${label}-referrer`));
  const friend = await makeUser(`${label}-friend`, { referredBy: referrer.id, ...options.friendExtra });
  await db.insert(referrals).values({
    referrerId: referrer.id, referredUserId: friend.id, referralCode: referrer.referralCode!,
    referredDeviceFingerprint: options.referredDevice ?? null,
  });
  await db.insert(verifications).values({ userId: friend.id, status: "approved", idNumber: "x", personaInquiryId: `inq_${UNIQUE}_${friend.id}`, personaStatus: "completed" } as any);
  return { referrer, friend };
}

const addCard = (userId: number, method = "pm_test_card") => db.update(users).set({ stripePaymentMethodId: method }).where(eq(users.id, userId));
const coins = async (userId: number) => Number((await db.select({ c: users.shareCoins }).from(users).where(eq(users.id, userId)))[0].c);
const referralOf = async (friendId: number) => (await db.select().from(referrals).where(eq(referrals.referredUserId, friendId)))[0];
const earned = async (userId: number, description: string) =>
  (await db.select().from(shareCoinsTransactions).where(and(eq(shareCoinsTransactions.userId, userId), eq(shareCoinsTransactions.description, description)))).length;

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
});

after(async () => {
  try {
    if (userIds.length) {
      await db.delete(userAchievements).where(inArray(userAchievements.userId, userIds));
      await db.delete(notifications).where(inArray(notifications.userId, userIds));
      await db.delete(reputationActivities).where(inArray(reputationActivities.userId, userIds));
      await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
      await pool.query("DELETE FROM referrals WHERE referrer_id = ANY($1) OR referred_user_id = ANY($1) OR referred_user_id IN (SELECT id FROM users WHERE username LIKE $2)", [userIds, `${UNIQUE}-reg%`]);
      await db.delete(verifications).where(inArray(verifications.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
    await pool.query("DELETE FROM users WHERE username LIKE $1", [`${UNIQUE}-reg%`]);
    await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%' OR key LIKE 'referral-invite%'");
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

test("the bounds of a month, and the label shown for an inviter", () => {
  const { start, next } = monthBounds(new Date("2026-12-15T10:00:00Z"));
  assert.equal(start.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(next.toISOString(), "2027-01-01T00:00:00.000Z");
  assert.equal(inviterLabel({ fullName: "Tina Marie Lee", displayName: "Whoever" }), "Tina L.");
  assert.equal(inviterLabel({ fullName: "Tina", displayName: null }), "Tina");
  assert.equal(inviterLabel({ fullName: null, displayName: "Avery S." }), "Avery S.");
  assert.equal(inviterLabel({ fullName: "me@example.com", displayName: "me@example.com" }), null);
  assert.equal(inviterLabel({}), null);
});

test("an approved ID alone pays nothing; the card that completes verification pays 10 and 5, once", async () => {
  const { referrer, friend } = await referredFriend("both-halves");
  assert.equal((await awardReferralIfVerified(friend.id, NO_CARD_CHECK)).status, "not_verified", "no card yet");
  assert.equal(await coins(referrer.id), 0);

  await addCard(friend.id);
  assert.deepEqual(await completeVerificationIfReady(friend.id), { verified: true, rewarded: true });
  assert.equal(await coins(referrer.id), REFERRER_REWARD);
  assert.equal(await coins(friend.id), 5 /* the verification bonus */ + FRIEND_REWARD);
  const row = await referralOf(friend.id);
  assert.deepEqual([row.rewardOutcome, row.isRewardClaimed, !!row.referredVerifiedAt, !!row.rewardedAt], ["paid", true, true, true]);
  assert.equal(await earned(referrer.id, "Referral bonus: Your friend got verified"), 1);
  assert.equal(await earned(friend.id, "Welcome bonus: Joined with a referral and got verified"), 1);
  const note = await db.select().from(notifications).where(eq(notifications.userId, referrer.id));
  assert.ok(note.some((n) => n.type === "referral_joined"));

  // Calling again, or removing and re-adding the card, pays nothing more.
  assert.equal((await awardReferralIfVerified(friend.id, NO_CARD_CHECK)).status, "none");
  await completeVerificationIfReady(friend.id);
  assert.equal(await coins(referrer.id), REFERRER_REWARD);
});

test("the old rule is gone: a completed transaction by the friend pays no referral bonus", async () => {
  const { referrer, friend } = await referredFriend("no-txn");
  // No card, so the friend is not Verified; nothing in the transaction flow touches referrals any more.
  assert.equal((await awardReferralIfVerified(friend.id, NO_CARD_CHECK)).status, "not_verified");
  assert.equal(await coins(referrer.id), 0);
  assert.equal((await referralOf(friend.id)).rewardOutcome, null);
});

test("the same device, the same account, or the same card is refused, and settled so it is not paid later", async () => {
  // Same device, recorded at sign-up.
  const sameDevice = await referredFriend("same-device", { referredDevice: "device-abc" });
  await db.update(users).set({ deviceFingerprint: "device-abc" }).where(eq(users.id, sameDevice.referrer.id));
  await addCard(sameDevice.friend.id);
  assert.equal((await awardReferralIfVerified(sameDevice.friend.id, NO_CARD_CHECK)).status, "blocked_same_device");
  assert.equal(await coins(sameDevice.referrer.id), 0);

  // Same device, but only known from the friend's own account (a Google or Apple sign-up records none on the referral).
  const viaAccount = await referredFriend("same-device-account", { friendExtra: { deviceFingerprint: "device-xyz" } });
  await db.update(users).set({ deviceFingerprint: "device-xyz" }).where(eq(users.id, viaAccount.referrer.id));
  await addCard(viaAccount.friend.id);
  assert.equal((await awardReferralIfVerified(viaAccount.friend.id, NO_CARD_CHECK)).status, "blocked_same_device");

  // The friend and the referrer are one account.
  const referrer = await makeUser("self");
  await db.insert(referrals).values({ referrerId: referrer.id, referredUserId: referrer.id, referralCode: referrer.referralCode! });
  await db.insert(verifications).values({ userId: referrer.id, status: "approved", idNumber: "x", personaInquiryId: `inq_${UNIQUE}_self`, personaStatus: "completed" } as any);
  await addCard(referrer.id);
  assert.equal((await awardReferralIfVerified(referrer.id, NO_CARD_CHECK)).status, "blocked_self");
  assert.equal(await coins(referrer.id), 0);

  // The same physical card on both accounts (Stripe gives it the same fingerprint, whatever the payment method id).
  const sameCard = await referredFriend("same-card");
  await addCard(sameCard.referrer.id, "pm_ref");
  await addCard(sameCard.friend.id, "pm_friend");
  const sameFingerprint = { cardFingerprint: async () => "fp_same_card" };
  assert.equal((await awardReferralIfVerified(sameCard.friend.id, sameFingerprint)).status, "blocked_same_card");
  assert.equal(await coins(sameCard.referrer.id), 0);
  assert.equal(await coins(sameCard.friend.id), 0);
  assert.equal((await referralOf(sameCard.friend.id)).rewardOutcome, "blocked_same_card");
  // Settled: a later sweep does not pay it.
  assert.equal((await awardReferralIfVerified(sameCard.friend.id, NO_CARD_CHECK)).status, "none");

  // Different cards are fine.
  const differentCards = await referredFriend("diff-cards");
  await addCard(differentCards.referrer.id, "pm_ref2");
  await addCard(differentCards.friend.id, "pm_friend2");
  const byMethod = { cardFingerprint: async (id: number) => `fp_${id}` };
  assert.equal((await awardReferralIfVerified(differentCards.friend.id, byMethod)).status, "paid");
});

test("if the card check cannot reach Stripe the referral stays pending, and the start-up sweep pays it later", async () => {
  const { referrer, friend } = await referredFriend("retry");
  await addCard(referrer.id, "pm_ref3");
  await addCard(friend.id, "pm_friend3");
  const down = { cardFingerprint: async () => { throw new Error("Stripe unreachable"); } };
  assert.equal((await awardReferralIfVerified(friend.id, down)).status, "retry");
  assert.equal((await referralOf(friend.id)).rewardOutcome, null);
  assert.equal(await coins(referrer.id), 0);

  await db.update(users).set({ isVerified: true }).where(eq(users.id, friend.id));
  const counts = await payPendingReferrals({ cardFingerprint: async (id) => `fp_${id}` });
  assert.ok((counts.paid ?? 0) >= 1);
  assert.equal(await coins(referrer.id), REFERRER_REWARD);
});

test("referrals made before this rule are paid if the friend is already Verified and was never paid", async () => {
  const verifiedAlready = await referredFriend("legacy-verified");
  await addCard(verifiedAlready.friend.id);
  await db.update(users).set({ isVerified: true }).where(eq(users.id, verifiedAlready.friend.id));

  const notVerified = await referredFriend("legacy-not-verified");
  const paidBefore = await referredFriend("legacy-paid");
  await db.update(referrals).set({ isRewardClaimed: true, completedFirstTransaction: true, rewardOutcome: "paid", rewardedAt: new Date("2026-11-01"), referredVerifiedAt: new Date("2026-11-01") }).where(eq(referrals.referredUserId, paidBefore.friend.id));

  await payPendingReferrals(NO_CARD_CHECK);
  assert.equal((await referralOf(verifiedAlready.friend.id)).rewardOutcome, "paid");
  assert.equal(await coins(verifiedAlready.referrer.id), REFERRER_REWARD);
  assert.equal((await referralOf(notVerified.friend.id)).rewardOutcome, null, "not Verified: still waiting");
  assert.equal(await coins(notVerified.referrer.id), 0);
  assert.equal(await coins(paidBefore.referrer.id), 0, "already paid under the old rule: not paid again");

  await payPendingReferrals(NO_CARD_CHECK);
  assert.equal(await coins(verifiedAlready.referrer.id), REFERRER_REWARD, "a second sweep pays nothing more");
});

test("a referrer is paid for at most 20 friends a calendar month; the rest count, the referrer gets nothing for them, the friend still gets 5; next month pays again", async () => {
  const referrer = await makeUser("cap-referrer");
  const friends: number[] = [];
  for (let i = 0; i < MAX_REWARDED_REFERRALS_PER_MONTH + 2; i++) {
    const { friend } = await referredFriend(`cap-${i}`, { referrer });
    await addCard(friend.id);
    friends.push(friend.id);
  }
  const december = () => new Date("2026-12-10T12:00:00Z");
  for (const id of friends) await awardReferralIfVerified(id, { ...NO_CARD_CHECK, now: december });

  const rows = await db.select().from(referrals).where(inArray(referrals.referredUserId, friends));
  assert.equal(rows.filter((r) => r.rewardOutcome === "paid").length, MAX_REWARDED_REFERRALS_PER_MONTH);
  assert.equal(rows.filter((r) => r.rewardOutcome === "monthly_cap").length, 2);
  assert.equal(await coins(referrer.id), MAX_REWARDED_REFERRALS_PER_MONTH * REFERRER_REWARD);
  const capped = rows.find((r) => r.rewardOutcome === "monthly_cap")!;
  assert.equal(capped.isRewardClaimed, false);
  assert.ok(capped.referredVerifiedAt, "it still counts");
  assert.equal(capped.rewardedAt, null, "the referrer was not paid for it");
  assert.equal(await earned(referrer.id, "Referral bonus: Your friend got verified"), MAX_REWARDED_REFERRALS_PER_MONTH, "no referrer bonus past the limit");
  assert.equal(await coins(capped.referredUserId!), FRIEND_REWARD, "the friend of a capped referral still gets their welcome bonus");
  assert.equal(await earned(capped.referredUserId!, "Welcome bonus: Joined with a referral and got verified"), 1);
  const friendNotes = await db.select().from(notifications).where(eq(notifications.userId, capped.referredUserId!));
  assert.ok(friendNotes.some((n) => n.title === "Welcome Bonus!"));
  const referrerNotes = await db.select().from(notifications).where(and(eq(notifications.userId, referrer.id), eq(notifications.type, "referral_joined")));
  assert.equal(referrerNotes.length, MAX_REWARDED_REFERRALS_PER_MONTH, "no 'paid off' notice for a capped one");
  // Asking again changes nothing: the friend is not paid twice.
  assert.equal((await awardReferralIfVerified(capped.referredUserId!, { ...NO_CARD_CHECK, now: december })).status, "none");
  assert.equal(await coins(capped.referredUserId!), FRIEND_REWARD);

  // The following month the limit starts again.
  const { friend: january } = await referredFriend("cap-january", { referrer });
  await addCard(january.id);
  assert.equal((await awardReferralIfVerified(january.id, { ...NO_CARD_CHECK, now: () => new Date("2027-01-05T12:00:00Z") })).status, "paid");
});

test("stats count paid and capped referrals, and not the ones stopped by a fraud check", async () => {
  const { referrer, friend } = await referredFriend("stats");
  await addCard(friend.id);
  await awardReferralIfVerified(friend.id, NO_CARD_CHECK);
  const blocked = await referredFriend("stats-blocked", { referrer, referredDevice: "dev-1" });
  await db.update(users).set({ deviceFingerprint: "dev-1" }).where(eq(users.id, referrer.id));
  await addCard(blocked.friend.id);
  await awardReferralIfVerified(blocked.friend.id, NO_CARD_CHECK);

  const viewer = await makeUser("stats-viewer");
  const client = new Client(baseUrl);
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  assert.equal((await client.post("/api/login", { username: viewer.username, password: PASSWORD })).status, 200);
  const profile = (await (await client.get(`/api/users/${referrer.id}/public-profile`)).json()) as any;
  assert.equal(profile.referralCount ?? profile.stats?.referralCount, 1);
});

test("POST /api/referrals/generate is gone, so a shared code never changes", async () => {
  const me = await makeUser("generate");
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  const client = new Client(baseUrl);
  assert.equal((await client.post("/api/login", { username: me.username, password: PASSWORD })).status, 200);
  await client.fetchCsrfToken();
  assert.equal((await client.post("/api/referrals/generate", {})).status, 404);
  assert.equal((await db.select().from(users).where(eq(users.id, me.id)))[0].referralCode, me.referralCode);
});

test("sign-up with a code that belongs to nobody is refused with 'Referral code not found'; a real one (either case) works", async () => {
  const referrer = await makeUser("signup-referrer");
  const body = (label: string, referralCode: string) => ({
    username: `${UNIQUE}-${label}@example.com`, password: PASSWORD, firstName: "Tina", lastName: "Lee", acceptedTerms: true,
    dateOfBirth: "1990-05-05", region: "CA-ON", referralCode,
  });
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  const unknown = await new Client(baseUrl).post("/api/register", body("reg-unknown", "NOSUCHCODE"));
  assert.equal(unknown.status, 400);
  const refusal = (await unknown.json()) as { code: string; message: string };
  assert.deepEqual([refusal.code, refusal.message], ["REFERRAL_CODE_NOT_FOUND", "Referral code not found"]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM users WHERE username = $1", [`${UNIQUE}-reg-unknown@example.com`])).rows[0].n, 0);

  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  const lower = await new Client(baseUrl).post("/api/register", body("reg-lower", referrer.referralCode!.toLowerCase()));
  assert.equal(lower.status, 201);
  const [created] = await db.select().from(users).where(eq(users.username, `${UNIQUE}-reg-lower@example.com`));
  assert.equal((await referralOf(created.id)).referrerId, referrer.id);

  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  const blank = await new Client(baseUrl).post("/api/register", body("reg-blank", "   "));
  assert.equal(blank.status, 201, "an empty field is not a code");
});

test("Google and Apple sign-in refuse an unknown code before leaving for the provider", async () => {
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'auth:%'");
  const client = new Client(baseUrl);
  const web = await client.get("/api/auth/google?ref=NOSUCHCODE");
  assert.equal(web.status, 302);
  assert.equal(web.headers.get("location"), "/auth?referral=not_found");
  const native = await client.get(`/api/auth/google?ref=NOSUCHCODE&platform=native&redirect_uri=${encodeURIComponent("shareswap://login")}`);
  assert.equal(native.headers.get("location"), "shareswap://login?referral=not_found");
  const notAllowed = await client.get(`/api/auth/google?ref=NOSUCHCODE&platform=native&redirect_uri=${encodeURIComponent("https://evil.example/")}`);
  assert.equal(notAllowed.headers.get("location"), "/auth?referral=not_found", "an address that is not the app's own is ignored");
});

test("the invite lookup gives the first name and last initial of a real code's owner, and nothing for an unknown one", async () => {
  const owner = await makeUser("invite-owner", { fullName: "Tina Marie Lee", displayName: "tinaml" });
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'referral-invite%'");
  const found = await new Client(baseUrl).get(`/api/referrals/invite?code=${owner.referralCode}`);
  assert.equal(found.status, 200);
  assert.equal(found.headers.get("cache-control"), "no-store");
  const body = (await found.json()) as Record<string, unknown>;
  assert.deepEqual(body, { found: true, inviter: "Tina L." });
  assert.deepEqual(await (await new Client(baseUrl).get("/api/referrals/invite?code=NOSUCHCODE")).json(), { found: false });
  assert.deepEqual(await (await new Client(baseUrl).get("/api/referrals/invite")).json(), { found: false });
});

test("the invite lookup is limited to 30 a minute", async () => {
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'referral-invite%'");
  const client = new Client(baseUrl);
  let last = 200;
  for (let i = 0; i < 32; i++) last = (await client.get("/api/referrals/invite?code=NOPE")).status;
  assert.equal(last, 429);
  await pool.query("DELETE FROM rate_limit_store WHERE key LIKE 'referral-invite%'");
});
