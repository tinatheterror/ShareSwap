import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, notifications, pool, reputationActivities, shareCoinsTransactions, users, verifications } from "@workspace/db";
import { cardExpiredCopy, cardExpiringCopy, CARD_EXPIRED_TYPE, CARD_EXPIRING_TYPE, sweepCardExpiry } from "./card-expiry-service.js";
import { completeVerificationIfReady } from "./verification-completion.js";
import { getVerificationForUser } from "./verification.js";

// The sweep: 30 days before a card expires the member is told; once it has expired the badge goes off and they are told again. The card is
// refreshed from Stripe first (the card updater may have given it a new expiry). Each notice is sent once. A valid card brings the badge
// back without a second reward.

const UNIQUE = `card-expiry-${Date.now()}`;
const NOW = new Date("2026-06-15T12:00:00Z");
const userIds: number[] = [];

type PushCall = { userId: number; title: string; body: string; data: unknown; category: string | undefined };
const pushes: PushCall[] = [];
const push = (async (userId: number, payload: any, category?: string) => { pushes.push({ userId, title: payload.title, body: payload.body, data: payload.data, category }); }) as any;

/** A Stripe whose customer's cards and expiry dates the test decides. */
function fakeStripe(cards: Record<string, { customer: string; month: number; year: number } | null>, defaults: Record<string, string> = {}) {
  return {
    customers: { retrieve: async (id: string) => ({ id, invoice_settings: { default_payment_method: defaults[id] ?? null } }) },
    paymentMethods: {
      retrieve: async (id: string) => {
        const card = cards[id];
        if (!card) throw Object.assign(new Error("No such PaymentMethod"), { statusCode: 404, code: "resource_missing" });
        return { id, customer: card.customer, card: { last4: "4242", brand: "visa", exp_month: card.month, exp_year: card.year } };
      },
    },
  } as any;
}

async function member(name: string, card: { month: number; year: number } | null, extra: Partial<typeof users.$inferInsert> = {}, idApproved = true) {
  const [row] = await db.insert(users).values({
    username: `${UNIQUE}-${name}`, password: "x", emailVerified: true, isVerified: !!card && idApproved,
    ...(card ? { stripeCustomerId: `cus_${name}`, stripePaymentMethodId: `pm_${name}`, paymentMethodBrand: "visa", paymentMethodLast4: "4242", paymentMethodExpMonth: card.month, paymentMethodExpYear: card.year } : {}),
    ...extra,
  } as any).returning({ id: users.id });
  userIds.push(row.id);
  if (idApproved) await db.insert(verifications).values({ userId: row.id, status: "approved", idNumber: "x", personaStatus: "approved" } as any);
  return row.id;
}
const stripeFor = (name: string, card: { month: number; year: number } | null) => fakeStripe({ [`pm_${name}`]: card && { customer: `cus_${name}`, ...card } }, { [`cus_${name}`]: `pm_${name}` });
const rowOf = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0];
const notesOf = async (id: number) => (await db.select().from(notifications).where(eq(notifications.userId, id))).map((n) => n.type).sort();
const sweep = (stripe: any, over: Record<string, unknown> = {}) => sweepCardExpiry({ now: NOW, getStripe: async () => stripe, push, ...over } as any);

before(() => { pushes.length = 0; });
after(async () => {
  try {
    await db.delete(notifications).where(inArray(notifications.userId, userIds));
    await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
    await db.delete(reputationActivities).where(inArray(reputationActivities.userId, userIds));
    await db.delete(verifications).where(inArray(verifications.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await pool.end();
  }
});

test("an expired card: the badge goes off, the member is told once (in the app and by push), and a second run sends nothing", async () => {
  const id = await member("expired", { month: 5, year: 2026 });
  const stripe = stripeFor("expired", { month: 5, year: 2026 }); // Stripe has no newer expiry
  const first = await sweep(stripe);
  assert.equal(first.badgesCleared >= 1, true);
  assert.equal((await rowOf(id)).isVerified, false);
  assert.deepEqual(await notesOf(id), [CARD_EXPIRED_TYPE]);
  const mine = pushes.filter((p) => p.userId === id);
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].title, mine[0].category], ["Your card has expired", "payments"]);
  assert.deepEqual(mine[0].data, { screen: "payment-methods", type: CARD_EXPIRED_TYPE });
  assert.match(mine[0].body, /Update your payment method/);
  assert.equal(mine[0].body, cardExpiredCopy({ userId: id, brand: "visa", last4: "4242", expMonth: 5, expYear: 2026 }).message);

  await sweep(stripe);
  assert.deepEqual(await notesOf(id), [CARD_EXPIRED_TYPE], "still one");
  assert.equal(pushes.filter((p) => p.userId === id).length, 1);
});

test("the card is refreshed from Stripe first: a new expiry from the card updater means no badge change and no notice", async () => {
  const id = await member("updated", { month: 5, year: 2026 });
  const before = pushes.length;
  const result = await sweep(stripeFor("updated", { month: 5, year: 2029 }));
  assert.equal(result.refreshed >= 1, true);
  const row = await rowOf(id);
  assert.deepEqual([row.paymentMethodExpMonth, row.paymentMethodExpYear, row.isVerified], [5, 2029, true]);
  assert.deepEqual(await notesOf(id), []);
  assert.equal(pushes.slice(before).filter((p) => p.userId === id).length, 0);
});

test("a badge switched off by expiry returns when the card updater gives a new expiry, with no second reward", async () => {
  const id = await member("restored", { month: 5, year: 2026 }, { isVerified: false });
  await db.insert(reputationActivities).values({ userId: id, activityType: "VERIFICATION_APPROVED", points: 50, description: "paid before" });
  const result = await sweep(stripeFor("restored", { month: 5, year: 2030 }));
  assert.equal(result.refreshed >= 1, true);
  const row = await rowOf(id);
  assert.equal(row.isVerified, true);
  assert.equal(Number(row.shareCoins ?? 0), 0, "no ShareCoins paid again");
  assert.deepEqual(await notesOf(id), []);
});

test("a card that expires within 30 days is warned about once; one that expires later is not", async () => {
  const soon = await member("soon", { month: 7, year: 2026 }); // expires 2026-08-01: 47 days after NOW -> not yet
  const within = await member("within", { month: 6, year: 2026 }); // expires 2026-07-01: 16 days after NOW
  const later = await member("later", { month: 12, year: 2026 });
  const stripe = fakeStripe({
    pm_soon: { customer: "cus_soon", month: 7, year: 2026 }, pm_within: { customer: "cus_within", month: 6, year: 2026 }, pm_later: { customer: "cus_later", month: 12, year: 2026 },
  }, { cus_soon: "pm_soon", cus_within: "pm_within", cus_later: "pm_later" });
  await sweep(stripe);
  assert.deepEqual(await notesOf(within), [CARD_EXPIRING_TYPE]);
  assert.deepEqual(await notesOf(soon), []);
  assert.deepEqual(await notesOf(later), []);
  const warned = pushes.filter((p) => p.userId === within);
  assert.deepEqual([warned.length, warned[0].title, warned[0].data], [1, "Your card expires soon", { screen: "payment-methods", type: CARD_EXPIRING_TYPE }]);
  assert.equal(warned[0].body, cardExpiringCopy({ userId: within, brand: "visa", last4: "4242", expMonth: 6, expYear: 2026 }).message);
  assert.equal((await rowOf(within)).isVerified, true, "still usable: the badge stays on until it expires");

  await sweep(stripe);
  assert.deepEqual(await notesOf(within), [CARD_EXPIRING_TYPE], "warned once");
  // 30 days later it expires: the warning is followed by the expired notice, and the badge goes off.
  await sweepCardExpiry({ now: new Date("2026-07-02T09:00:00Z"), getStripe: async () => stripe, push } as any);
  assert.deepEqual(await notesOf(within), [CARD_EXPIRED_TYPE, CARD_EXPIRING_TYPE].sort());
  assert.equal((await rowOf(within)).isVerified, false);
});

test("a card Stripe no longer has is cleared like a removal, and is not announced as expired", async () => {
  const id = await member("gone", { month: 5, year: 2026 });
  const result = await sweep(fakeStripe({ pm_gone: null }, { cus_gone: "pm_gone" }));
  assert.equal(result.cleared >= 1, true);
  const row = await rowOf(id);
  assert.deepEqual([row.stripePaymentMethodId, row.isVerified], [null, false]);
  assert.deepEqual(await notesOf(id), []);
});

test("if Stripe cannot be asked the stored expiry decides: the badge still goes off", async () => {
  const id = await member("outage", { month: 4, year: 2026 });
  const broken = { customers: { retrieve: async () => { throw new Error("network down"); } }, paymentMethods: { retrieve: async () => { throw new Error("network down"); } } } as any;
  const originalError = console.error;
  console.error = () => {};
  try { await sweep(broken); } finally { console.error = originalError; }
  assert.equal((await rowOf(id)).isVerified, false);
  assert.deepEqual(await notesOf(id), [CARD_EXPIRED_TYPE]);
});

test("a dry run counts and changes nothing", async () => {
  const id = await member("dry", { month: 5, year: 2026 });
  const result = await sweep(stripeFor("dry", { month: 5, year: 2026 }), { dryRun: true });
  assert.equal(result.expiredFound >= 1, true);
  assert.equal((await rowOf(id)).isVerified, true);
  assert.deepEqual(await notesOf(id), []);
});

test("an expired card is not a card on file: no borrow or rent, no badge from completing verification; a valid card restores it with no second reward", async () => {
  const id = await member("gate", { month: 1, year: 2020 }, { isVerified: false });
  const gate = await getVerificationForUser(id);
  assert.deepEqual([gate.paymentVerified, gate.canBorrow, gate.canRent, gate.missing], [false, false, false, ["card"]]);
  assert.deepEqual(await completeVerificationIfReady(id), { verified: false, rewarded: false });
  assert.equal((await rowOf(id)).isVerified, false);

  await db.update(users).set({ paymentMethodExpMonth: 12, paymentMethodExpYear: 2099 }).where(eq(users.id, id));
  const back = await getVerificationForUser(id);
  assert.deepEqual([back.paymentVerified, back.canBorrow, back.canRent], [true, true, true]);
  assert.deepEqual(await completeVerificationIfReady(id), { verified: true, rewarded: true }, "first time both halves are done: the reward");
  await db.update(users).set({ paymentMethodExpMonth: 1, paymentMethodExpYear: 2020, isVerified: false }).where(eq(users.id, id));
  await db.update(users).set({ paymentMethodExpMonth: 12, paymentMethodExpYear: 2099 }).where(eq(users.id, id));
  assert.deepEqual(await completeVerificationIfReady(id), { verified: true, rewarded: false }, "back again: the badge, no second reward");
});
