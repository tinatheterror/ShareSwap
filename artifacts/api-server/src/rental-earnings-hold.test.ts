import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, pool, rentalPayouts, shareCoinsTransactions, users, walletTransactions } from "@workspace/db";
import { EARNINGS_HOLD_DAYS, EARNINGS_HOLD_MS, earningsAvailableAt, earningsHoldPassed, earningsNotBefore } from "./rental-earnings-hold.js";
import { releaseHeldRentalPayout, runRentalEarningsRelease } from "./rental-payout-service.js";
import { getWalletSummary } from "./wallet-summary.js";

// Earnings are released at handoff or 3 days after the renter's charge, whichever is later; until then they are pending.

const UNIQUE = `earnings-hold-${Date.now()}`;
const DAY = 24 * 60 * 60 * 1000;
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];
let ownerId: number;
let borrowerId: number;

async function rental(opts: { chargedDaysAgo: number; handedOff: boolean; handoffDaysAgo?: number }) {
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

const payoutStatus = async (requestId: number) => (await db.select({ s: rentalPayouts.status }).from(rentalPayouts).where(eq(rentalPayouts.requestId, requestId)))[0].s;
const wallet = async () => (await db.select({ available: users.rentalBalance, pending: users.pendingRentalBalance }).from(users).where(eq(users.id, ownerId)))[0];
const resetWallet = (pending: string) => db.update(users).set({ rentalBalance: "0.00", pendingRentalBalance: pending }).where(eq(users.id, ownerId));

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

test("the hold is 3 days; availability is the later of handoff and the end of the hold, unknown before handoff", () => {
  assert.equal(EARNINGS_HOLD_DAYS, 3);
  const charged = new Date("2026-12-10T12:00:00Z");
  assert.equal(earningsNotBefore(charged).toISOString(), "2026-12-13T12:00:00.000Z");
  assert.equal(earningsHoldPassed(charged, new Date(charged.getTime() + EARNINGS_HOLD_MS - 1)), false);
  assert.equal(earningsHoldPassed(charged, new Date(charged.getTime() + EARNINGS_HOLD_MS)), true);
  assert.equal(earningsAvailableAt(charged, null), null);
  assert.equal(earningsAvailableAt(charged, new Date("2026-12-11T00:00:00Z"))!.toISOString(), "2026-12-13T12:00:00.000Z"); // handoff first: wait for the hold
  assert.equal(earningsAvailableAt(charged, new Date("2026-12-20T00:00:00Z"))!.toISOString(), "2026-12-20T00:00:00.000Z"); // handoff last: at handoff
});

test("at handoff, earnings still inside the hold stay held (pending); once the hold passes they are credited", async () => {
  const r = await rental({ chargedDaysAgo: 1, handedOff: true });
  const base = { requestId: r.requestId, ownerId, itemId: r.itemId, itemName: "Thing", logTag: "test" };
  await resetWallet("95.00");
  assert.equal(await releaseHeldRentalPayout(base), false);
  assert.equal(await payoutStatus(r.requestId), "held");
  assert.deepEqual(await wallet(), { available: "0.00", pending: "95.00" });
  // 2 days later the hold has passed.
  assert.equal(await releaseHeldRentalPayout({ ...base, now: new Date(Date.now() + 2 * DAY + 60_000) }), true);
  assert.equal(await payoutStatus(r.requestId), "released");
  assert.deepEqual(await wallet(), { available: "95.00", pending: "0.00" });
});

test("the scheduled job releases only rentals that were handed off AND whose hold has passed", async () => {
  const matured = await rental({ chargedDaysAgo: 4, handedOff: true });
  const inHold = await rental({ chargedDaysAgo: 1, handedOff: true });
  const noHandoff = await rental({ chargedDaysAgo: 5, handedOff: false });
  const scope = [matured.requestId, inHold.requestId, noHandoff.requestId];
  await resetWallet("285.00");
  const result = await runRentalEarningsRelease(new Date(), scope);
  assert.deepEqual(result, { found: 1, released: 1 });
  assert.equal(await payoutStatus(matured.requestId), "released");
  assert.equal(await payoutStatus(inHold.requestId), "held");
  assert.equal(await payoutStatus(noHandoff.requestId), "held");
  assert.deepEqual(await wallet(), { available: "95.00", pending: "190.00" });
  // Running again changes nothing; once the hold passes the second one is released, the unhanded one never is.
  assert.deepEqual(await runRentalEarningsRelease(new Date(), scope), { found: 0, released: 0 });
  assert.deepEqual(await runRentalEarningsRelease(new Date(Date.now() + 3 * DAY), scope), { found: 1, released: 1 });
  assert.equal(await payoutStatus(inHold.requestId), "released");
  assert.equal(await payoutStatus(noHandoff.requestId), "held");
});

test("history shows pending earnings with their date: known after handoff, 'not before' until then", async () => {
  const handedOff = await rental({ chargedDaysAgo: 1, handedOff: true, handoffDaysAgo: 0 });
  const notYet = await rental({ chargedDaysAgo: 1, handedOff: false });
  const { transactions } = await getWalletSummary(ownerId, { limit: 100 });
  const rowFor = (requestId: number) => transactions.find((t) => t.id < 0 && t.requestId === requestId)!;
  const a = rowFor(handedOff.requestId);
  assert.equal(a.state, "pending");
  assert.ok(a.availableAt, "the date is known after handoff");
  const [row] = await db.select({ createdAt: rentalPayouts.createdAt }).from(rentalPayouts).where(eq(rentalPayouts.requestId, handedOff.requestId));
  assert.equal(a.availableAt, earningsNotBefore(row.createdAt!).toISOString()); // handoff was before the end of the hold
  assert.equal(a.notBefore, a.availableAt);
  const b = rowFor(notYet.requestId);
  assert.equal(b.availableAt, null);
  assert.ok(b.notBefore);
});
