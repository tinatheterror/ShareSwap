import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, pool, rentalPayouts, shareCoinsTransactions, users, walletTransactions } from "@workspace/db";
import { ownerCanCashOut, releaseHeldRentalPayout, rentalPaymentReadyMessage, runRentalEarningsRelease } from "./rental-payout-service.js";

// The "Rental Payment Ready" notification asks an owner who cannot cash out yet to connect their bank; everyone else keeps the usual line.

const UNIQUE = `payment-ready-${Date.now()}`;
const DAY = 24 * 60 * 60 * 1000;
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];
let ownerId: number;
let borrowerId: number;

async function rental(opts: { chargedDaysAgo: number; handedOff: boolean; handoffDaysAgo?: number } = { chargedDaysAgo: 4, handedOff: true }) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-item-${itemIds.length}`, description: "x", conditionRating: 4, photos: [], isRentable: true, isAvailable: true,
    replacementValue: 100, securityDeposit: "10.00", lendingDuration: 7, shareCoinsReward: "0", shareCoinPrice: "7.00",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: borrowerId, requestType: "RENT", status: "IN_PROGRESS", paymentCurrency: "cad",
    startDate: new Date("2026-10-01T00:00:00.000Z"), endDate: new Date("2026-10-08T00:00:00.000Z"),
    ownerConfirmedHandoff: true, borrowerConfirmedHandoff: opts.handedOff,
    handoffConfirmedAt: opts.handedOff ? new Date(Date.now() - (opts.handoffDaysAgo ?? 0) * DAY) : null,
    rentalAmount: "100.00",
  } as any).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  await db.insert(rentalPayouts).values({
    userId: ownerId, requestId: request.id, amount: "100.00", rentalAmount: "100.00", platformFee: "5.00", processingFee: "0.00",
    netAmount: "95.00", status: "held", createdAt: new Date(Date.now() - opts.chargedDaysAgo * DAY),
  });
  return { requestId: request.id, itemId: item.id };
}

const resetWallet = (pending: string) => db.update(users).set({ rentalBalance: "0.00", pendingRentalBalance: pending }).where(eq(users.id, ownerId));
const readyNote = async (requestId: number) => (await db.select({ message: notifications.message, type: notifications.type }).from(notifications).where(eq(notifications.requestId, requestId)))[0];
const setAccount = (accountId: string | null) => db.update(users).set({ stripeConnectedAccountId: accountId }).where(eq(users.id, ownerId));
const stripeSays = (payoutsEnabled: boolean) => ({ accounts: { retrieve: async () => ({ payouts_enabled: payoutsEnabled }) } });

before(async () => {
  const [owner, borrower] = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, password: "x", emailVerified: true },
    { username: `${UNIQUE}-borrower`, password: "x", emailVerified: true, shareCoins: "50.00" },
  ]).returning({ id: users.id });
  ownerId = owner.id;
  borrowerId = borrower.id;
  userIds.push(owner.id, borrower.id);
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(walletTransactions).where(inArray(walletTransactions.requestId, requestIds));
      await db.delete(rentalPayouts).where(inArray(rentalPayouts.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (userIds.length) await db.delete(notifications).where(inArray(notifications.userId, userIds));
    if (userIds.length) await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await pool.end();
  }
});

const NAME = "Camera";
async function release(r: { requestId: number; itemId: number }, stripe?: any) {
  await resetWallet("95.00");
  assert.equal(await releaseHeldRentalPayout({ requestId: r.requestId, ownerId, itemId: r.itemId, itemName: NAME, logTag: "test", stripe }), true);
  return readyNote(r.requestId);
}

test("no payout account: the notification says the money is ready and asks to connect the bank", async () => {
  await setAccount(null);
  const note = await release(await rental());
  assert.equal(note.type, "payment_received");
  assert.equal(note.message, "$95.00 from Camera is ready. Connect your bank to cash out.");
});

test("an account whose payouts are not enabled gets the same line", async () => {
  await setAccount("acct_test_not_enabled");
  const note = await release(await rental(), stripeSays(false));
  assert.equal(note.message, "$95.00 from Camera is ready. Connect your bank to cash out.");
});

test("an owner with payouts enabled keeps the current text", async () => {
  await setAccount("acct_test_enabled");
  const note = await release(await rental(), stripeSays(true));
  assert.equal(note.message, '$95.00 earned from "Camera" — ready to withdraw.');
});

test("when Stripe cannot be asked, the current text is kept rather than a wrong prompt", async () => {
  await setAccount("acct_test_unreachable");
  const failing = { accounts: { retrieve: async () => { throw new Error("stripe down"); } } };
  const note = await release(await rental(), failing);
  assert.equal(note.message, '$95.00 earned from "Camera" — ready to withdraw.');
  assert.equal(await ownerCanCashOut(ownerId, failing as any), null);
});

test("the scheduled job passes the Stripe client through, so the wording follows the owner's payout status", async () => {
  await setAccount("acct_test_job");
  const r = await rental({ chargedDaysAgo: 4, handedOff: true });
  await resetWallet("95.00");
  assert.deepEqual(await runRentalEarningsRelease(new Date(), [r.requestId], stripeSays(false) as any), { found: 1, released: 1 });
  assert.match((await readyNote(r.requestId)).message ?? "", /Connect your bank to cash out\.$/);
});

test("message wording: the connect prompt is added to the dispute line too, and only when the owner cannot cash out", () => {
  const base = { net: 95, itemName: "A very long camera name indeed", toBalanceDollars: "45.00", paidToDebtsCents: 5000 };
  assert.equal(
    rentalPaymentReadyMessage({ ...base, canCashOut: false }),
    '$95.00 earned from "A very long camera n…". $50.00 went to a payment dispute you owe, and $45.00 is in your wallet. Connect your bank to cash out.',
  );
  assert.ok(!rentalPaymentReadyMessage({ ...base, canCashOut: true }).includes("Connect your bank"));
  assert.ok(!rentalPaymentReadyMessage({ ...base, canCashOut: null }).includes("Connect your bank"));
  assert.equal(rentalPaymentReadyMessage({ net: 12.5, itemName: "Tent", toBalanceDollars: "12.50", paidToDebtsCents: 0, canCashOut: false }), "$12.50 from Tent is ready. Connect your bank to cash out.");
});
