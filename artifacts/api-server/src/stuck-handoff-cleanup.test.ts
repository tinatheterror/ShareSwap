import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import {
  db, itemRequests, items, messages, notifications, pool, rentalPayouts, requestLifecycleEvents, requestRefunds, shareCoinHolds, users, walletChargebacks, walletTransactions,
} from "@workspace/db";
import { hashPassword } from "./auth.js";
import { freezeRentalEarnings } from "./rental-earnings-freeze.js";
import { cleanupStuckHandoffRequests } from "./stuck-handoff-cleanup.js";
import { ensureCancellationRecord, ensureJobSwitchesTable, ensureScheduledJobRunsTable } from "./startup-migrations.js";
import { fakeStripe } from "./test-fixtures/fake-stripe.js";
import { recordWalletEntry, rentalEarningKey } from "./wallet-ledger.js";

// The boot cleanup that goes with removing handoff disputes: a request left HANDOFF_DISPUTED or HANDOFF_FLAGGED is cancelled with
// everything refunded; one left waiting on a single confirmation goes back to the code step; frozen earnings are settled with it.

const UNIQUE = `stuck-handoff-${Date.now()}`;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
const stripe = fakeStripe({ refundIdPrefix: `re_${UNIQUE}_` });
let ownerId: number;
let borrowerId: number;
let counter = 0;

const quiet = { log: () => {} };
const getStripe = async () => stripe.client as any;
const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];

async function newItem(kind: "rent" | "other" = "other") {
  const n = ++counter;
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-item-${n}`, description: "stuck handoff cleanup", conditionRating: 4, photos: [], isRentable: kind === "rent", isSwappable: true, isLendable: true,
    isAvailable: false, replacementValue: 100, securityDeposit: "10.00", lendingDuration: 7, shareCoinsReward: "0",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  return { id: item.id, n };
}

async function request(type: string, status: string, fields: Record<string, unknown> = {}) {
  const item = await newItem(type === "RENT" ? "rent" : "other");
  const [row] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: borrowerId, requestType: type, status, paymentCurrency: "cad",
    startDate: new Date("2026-10-05T00:00:00.000Z"), endDate: new Date("2026-10-08T00:00:00.000Z"), ...fields,
  } as any).returning({ id: itemRequests.id });
  requestIds.push(row.id);
  return { id: row.id, itemId: item.id, n: item.n };
}

/** A rental whose handoff was confirmed and disputed: the owner's earnings released and frozen, the deposit held. */
async function disputedRental(status = "HANDOFF_DISPUTED") {
  const next = counter + 2; // newItem() inside request() bumps the counter once
  const { id, itemId } = await request("RENT", status, {
    handoffAutoAdvanced: true, depositMethod: "in_app", depositPaymentIntentId: `pi_dep_${next}`, depositStatus: "held", depositMode: "authorization",
    trustDepositAmount: "10.00", platformFeeChargeId: `pi_fee_${next}`, rentalAmount: "100.00",
  });
  const [payout] = await db.insert(rentalPayouts).values({
    userId: ownerId, requestId: id, amount: "100.00", rentalAmount: "100.00", netAmount: "95.00", status: "released", stripePaymentIntentId: `pi_rental_${next}`,
  }).returning();
  await db.delete(walletTransactions).where(eq(walletTransactions.userId, ownerId));
  await db.update(users).set({ rentalBalance: "95.00", pendingRentalBalance: "0.00" }).where(eq(users.id, ownerId));
  await recordWalletEntry(db, { userId: ownerId, kind: "rental_payout", amountCents: 9500, currency: "cad", requestId: id, rentalPayoutId: payout.id, idempotencyKey: rentalEarningKey(payout.id) });
  await freezeRentalEarnings(id);
  return { id, itemId, payoutId: payout.id };
}

before(async () => {
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensureCancellationRecord();
  const password = await hashPassword("StuckHandoff!42");
  const created = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, password, emailVerified: true },
    { username: `${UNIQUE}-borrower`, password, emailVerified: true },
  ]).returning({ id: users.id });
  userIds.push(...created.map((u) => u.id));
  [ownerId, borrowerId] = [created[0].id, created[1].id];
});

after(async () => {
  try {
    await db.delete(walletChargebacks).where(eq(walletChargebacks.userId, ownerId));
    await db.delete(walletTransactions).where(eq(walletTransactions.userId, ownerId));
    if (requestIds.length) {
      await db.delete(requestRefunds).where(inArray(requestRefunds.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(shareCoinHolds).where(inArray(shareCoinHolds.requestId, requestIds));
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(rentalPayouts).where(inArray(rentalPayouts.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (userIds.length) await db.delete(notifications).where(inArray(notifications.userId, userIds));
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await pool.end();
  }
});

test("a disputed rental is cancelled with the payment, fee and deposit refunded and the frozen earnings reversed; a second run finds nothing", async () => {
  const { id, itemId, payoutId } = await disputedRental();
  const before = stripe.calls.refunds.length;
  const result = await cleanupStuckHandoffRequests({ getStripe, onlyRequestIds: [id], ...quiet });
  assert.deepEqual(result.cancelled, [id]);
  assert.deepEqual(result.failed, []);

  const row = await load(id);
  assert.equal(row.status, "CANCELLED");
  assert.equal(row.cancelledFromStatus, "HANDOFF_DISPUTED");
  assert.equal(row.depositStatus, "released");
  assert.equal(row.depositOperationToken, null);
  assert.equal((await db.select({ s: rentalPayouts.status }).from(rentalPayouts).where(eq(rentalPayouts.id, payoutId)))[0].s, "reversed");
  const [wallet] = await db.select({ b: users.rentalBalance, p: users.pendingRentalBalance }).from(users).where(eq(users.id, ownerId));
  assert.deepEqual([Number(wallet.b), Number(wallet.p)], [0, 0], "the earnings are gone from the wallet");
  assert.equal((await db.select({ a: items.isAvailable }).from(items).where(eq(items.id, itemId)))[0].a, true, "the item is back");
  assert.equal(stripe.calls.refunds.length - before, 2, "the rental payment and the platform fee were refunded");
  const ledger = await db.select().from(requestRefunds).where(eq(requestRefunds.requestId, id));
  assert.deepEqual(ledger.map((r) => r.kind).sort(), ["deposit_hold_release", "platform_fee_refund", "rental_refund"]);

  const again = await cleanupStuckHandoffRequests({ getStripe, onlyRequestIds: [id], ...quiet });
  assert.deepEqual([again.cancelled, again.reverted, again.earningsSettled, again.failed], [[], [], [], []]);
});

test("a flagged swap and a disputed borrow with nothing paid are cancelled too, and no Stripe client is needed for them", async () => {
  const swap = await request("SWAP", "HANDOFF_FLAGGED");
  const borrow = await request("BORROW", "HANDOFF_DISPUTED");
  let asked = 0;
  const result = await cleanupStuckHandoffRequests({
    getStripe: async () => { asked += 1; return { paymentIntents: {}, refunds: {} } as any; }, onlyRequestIds: [swap.id, borrow.id], ...quiet,
  });
  assert.deepEqual(result.cancelled.sort(), [swap.id, borrow.id].sort());
  assert.equal(asked, 1);
  assert.equal((await load(swap.id)).status, "CANCELLED");
  assert.equal((await load(swap.id)).cancelledFromStatus, "HANDOFF_FLAGGED");
  assert.equal((await load(borrow.id)).status, "CANCELLED");
});

test("when Stripe cannot be reached the disputed request is left as it was, nothing throws, and the other fixes still run", async () => {
  const disputed = await request("BORROW", "HANDOFF_DISPUTED");
  const waiting = await request("SWAP", "AWAITING_HANDOFF_CONFIRM", { ownerConfirmedHandoff: true, handoffPin: "1111", handoffConfirmDeadline: new Date() });
  const logs: string[] = [];
  const result = await cleanupStuckHandoffRequests({
    getStripe: async () => { throw new Error("no stripe key"); }, onlyRequestIds: [disputed.id, waiting.id], log: (line) => logs.push(line),
  });
  assert.deepEqual(result.cancelled, []);
  assert.equal((await load(disputed.id)).status, "HANDOFF_DISPUTED", "left for the next boot");
  assert.deepEqual(result.reverted, [waiting.id]);
  assert.ok(logs.some((line) => line.includes("Stripe is not available")), logs.join("\n"));
});

test("a request waiting on one person's confirmation goes back to the code step with the confirmation cleared", async () => {
  const withDeposit = await request("BORROW", "AWAITING_HANDOFF_CONFIRM", {
    depositPaymentIntentId: "pi_x", depositStatus: "held", ownerConfirmedHandoff: true, ownerConfirmedHandoffAt: new Date(), handoffConfirmDeadline: new Date(), handoffPin: "2222",
  });
  const swap = await request("SWAP", "AWAITING_HANDOFF_CONFIRM", { borrowerConfirmedHandoff: true, borrowerConfirmedHandoffAt: new Date(), handoffConfirmDeadline: new Date(), handoffPin: "3333" });
  const result = await cleanupStuckHandoffRequests({ getStripe, onlyRequestIds: [withDeposit.id, swap.id], ...quiet });
  assert.deepEqual(result.reverted.sort(), [withDeposit.id, swap.id].sort());

  const a = await load(withDeposit.id);
  assert.equal(a.status, "DEPOSIT_CONFIRMED");
  assert.deepEqual([a.ownerConfirmedHandoff, a.borrowerConfirmedHandoff, a.handoffConfirmDeadline, a.handoffPin], [false, false, null, "2222"], "the code is kept");
  const b = await load(swap.id);
  assert.equal(b.status, "ACCEPTED");
  assert.deepEqual([b.ownerConfirmedHandoff, b.borrowerConfirmedHandoff, b.handoffConfirmDeadline, b.handoffPin], [false, false, null, "3333"]);
});

test("earnings still frozen on a request that is no longer disputed are settled with it", async () => {
  const { id, payoutId } = await disputedRental("CANCELLED");
  const result = await cleanupStuckHandoffRequests({ getStripe, onlyRequestIds: [id], ...quiet });
  assert.deepEqual(result.earningsSettled, [id]);
  assert.equal((await db.select({ s: rentalPayouts.status }).from(rentalPayouts).where(eq(rentalPayouts.id, payoutId)))[0].s, "reversed");
});

test("with nothing to do it does nothing and does not even ask for Stripe", async () => {
  let asked = 0;
  const result = await cleanupStuckHandoffRequests({ getStripe: async () => { asked += 1; return {} as any; }, onlyRequestIds: [], ...quiet });
  assert.deepEqual([result.cancelled, result.reverted, result.earningsSettled, result.failed], [[], [], [], []]);
  assert.equal(asked, 0);
});
