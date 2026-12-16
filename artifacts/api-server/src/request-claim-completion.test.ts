import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import {
  db, depositSettlementOperations, itemRequests, items, messages, notifications, pool, rentalPayouts, requestLifecycleEvents, securityClaims, shareCoinHolds, shareCoinsTransactions, users, walletTransactions,
} from "@workspace/db";
import { claimDepositTerminalAction } from "./deposit-renewal-service.js";
import { completeRequestsWithResolvedClaims } from "./request-claim-completion.js";
import { releaseStrandedRentalPayouts } from "./rental-payout-service.js";
import { placeHold, releaseHoldsOfEndedRequests, reservedBalance, settleRequestCoins, totalBalance } from "./sharecoin-funds.js";
import { finalizeDisputeReleaseToBorrower, releaseRejectedClaim, settleApprovedClaim } from "./security-claims-service.js";

const unique = `claim-completion-${Date.now()}`;
const DAY = 86_400_000;
let ownerId = 0;
let borrowerId = 0;
let itemId = 0;
const requestIds: number[] = [];

function fakeStripe(paymentIntentId: string) {
  const intent: any = { id: paymentIntentId, status: "succeeded", latest_charge: { id: "ch_fake", payment_method_details: { card: { brand: "visa", last4: "4242" } } } };
  return {
    paymentIntents: { retrieve: async () => intent, capture: async () => intent, cancel: async () => { intent.status = "canceled"; return intent; } },
    refunds: { create: async (params: any) => ({ id: `re_${unique}_${Math.random()}`, status: "succeeded", amount: params.amount, metadata: params.metadata ?? {} }), list: async () => ({ data: [] }) },
  } as any;
}

/** A rental whose return was reported damaged: DISPUTED, its payout held, the claim the report opened in the given state. */
async function disputedRental(opts: { claimStatus?: string; settlement?: string; chargedDaysAgo?: number; requestType?: string; noPayout?: boolean; extra?: Partial<typeof itemRequests.$inferInsert> } = {}) {
  const pi = `pi_${unique}_${requestIds.length}`;
  const [request] = await db.insert(itemRequests).values({
    itemId, requesterId: borrowerId, requestType: opts.requestType ?? "RENT", status: "DISPUTED", paymentCurrency: "cad",
    handoffConfirmedAt: new Date(Date.now() - 5 * DAY), returnConfirmedAt: new Date(),
    trustDepositAmount: "100.00", depositStatus: "captured", depositPaymentIntentId: pi, depositMode: "authorization",
    depositCapturedAmount: "100.00", depositCapturedAt: new Date(), depositCardBrand: "visa", depositCardLast4: "4242", rentalAmount: "50.00",
    ...opts.extra,
  }).returning();
  requestIds.push(request.id);
  const claimStatus = opts.claimStatus ?? "APPROVED";
  const [claim] = await db.insert(securityClaims).values({
    requestId: request.id, ownerId, borrowerId, claimType: "damage", status: claimStatus, reason: "Cracked screen",
    evidence: ["https://example.invalid/evidence.jpg"], borrowerNotifiedAt: new Date(), requestedAmount: "100.00",
    approvedAmount: claimStatus === "APPROVED" ? "40.00" : "0.00", ...(opts.settlement ? { settlementStatus: opts.settlement } : {}),
  }).returning();
  const [payout] = opts.noPayout ? [undefined as never] : await db.insert(rentalPayouts).values({
    userId: ownerId, requestId: request.id, amount: "50.00", rentalAmount: "50.00", platformFee: "5.00", processingFee: "1.00", netAmount: "44.00",
    status: "held", kind: "rental", createdAt: new Date(Date.now() - (opts.chargedDaysAgo ?? 4) * DAY),
  } as any).returning();
  return { request, claim, payout, pi };
}

const state = async (requestId: number, payoutId: number) => ({
  request: (await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status,
  payout: (await db.select().from(rentalPayouts).where(eq(rentalPayouts.id, payoutId)))[0].status,
});
const requestStatus = async (requestId: number) => (await db.select({ s: itemRequests.status }).from(itemRequests).where(eq(itemRequests.id, requestId)))[0].s;
const itemAvailable = async () => (await db.select({ a: items.isAvailable }).from(items).where(eq(items.id, itemId)))[0].a;
const everyoneNotes = async (requestId: number) => db.select().from(notifications).where(eq(notifications.requestId, requestId));
const ownerNotes = async (requestId: number) => (await db.select().from(notifications).where(and(eq(notifications.requestId, requestId), eq(notifications.userId, ownerId)))).sort((a, b) => a.id - b.id);
const ownerBalance = async () => Number((await db.select({ b: users.rentalBalance }).from(users).where(eq(users.id, ownerId)))[0].b ?? 0);
const fakePush = () => {
  const sent: { userId: number; title: string; body: string; category?: string; data?: unknown }[] = [];
  const push = (async (userId: number, payload: { title: string; body: string; data?: unknown }, category?: string) => { sent.push({ userId, title: payload.title, body: payload.body, category, data: payload.data }); }) as never;
  return { sent, push };
};

before(async () => {
  const created = await db.insert(users).values([{ username: `${unique}-owner` }, { username: `${unique}-renter` }]).returning({ id: users.id });
  [ownerId, borrowerId] = [created[0].id, created[1].id];
  const [item] = await db.insert(items).values({ ownerId, name: `${unique}-item`, description: "claim completion test", conditionRating: 5, photos: [], shareCoinsReward: "0", isAvailable: false }).returning({ id: items.id });
  itemId = item.id;
});
afterEach(async () => {
  if (requestIds.length) {
    await db.delete(messages).where(inArray(messages.requestId, requestIds));
    await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
    await db.delete(walletTransactions).where(inArray(walletTransactions.requestId, requestIds));
    await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
    await db.delete(depositSettlementOperations).where(inArray(depositSettlementOperations.requestId, requestIds));
    await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
    await db.delete(rentalPayouts).where(inArray(rentalPayouts.requestId, requestIds));
    await db.delete(shareCoinHolds).where(inArray(shareCoinHolds.requestId, requestIds));
    await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    requestIds.length = 0;
  }
  await db.update(users).set({ rentalBalance: "0", shareCoins: "0" }).where(inArray(users.id, [ownerId, borrowerId]));
});
after(async () => {
  await db.delete(walletTransactions).where(eq(walletTransactions.userId, ownerId));
  await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, [ownerId, borrowerId]));
  await db.delete(items).where(eq(items.id, itemId));
  await db.delete(users).where(inArray(users.id, [ownerId, borrowerId]));
  await pool.end();
});

test("owner wins: a settled claim completes the disputed rental, pays the owner the held earnings and tells them", async () => {
  const f = await disputedRental({ claimStatus: "APPROVED" });
  assert.deepEqual(await state(f.request.id, f.payout.id), { request: "DISPUTED", payout: "held" });
  assert.deepEqual((await settleApprovedClaim(f.claim.id, fakeStripe(f.pi))).done, true);
  assert.deepEqual(await state(f.request.id, f.payout.id), { request: "DISPUTED", payout: "held" }, "settling the claim alone does not move the rental");

  const before = await ownerBalance();
  const result = await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] });
  assert.deepEqual([result.completed, result.released], [[f.request.id], [f.request.id]]);
  assert.deepEqual(await state(f.request.id, f.payout.id), { request: "COMPLETED", payout: "released" });
  assert.equal(Math.round((await ownerBalance() - before) * 100), 4400, "the owner's net earnings reached the wallet");
  const ready = (await ownerNotes(f.request.id)).filter((n) => n.type === "payment_received");
  assert.equal(ready.length, 1);
  assert.equal(ready[0].title, "Rental Payment Ready");
});

test("renter wins: a rejected claim whose deposit was returned completes the rental, and the owner is still paid for the rental", async () => {
  const f = await disputedRental({ claimStatus: "REJECTED", settlement: "PENDING" });
  const before = await ownerBalance();
  assert.deepEqual(await releaseRejectedClaim(f.claim.id, fakeStripe(f.pi)), { done: true });
  assert.equal((await db.select().from(securityClaims).where(eq(securityClaims.id, f.claim.id)))[0].settlementStatus, "SETTLED");
  assert.deepEqual(await state(f.request.id, f.payout.id), { request: "DISPUTED", payout: "held" });

  await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] });
  assert.deepEqual(await state(f.request.id, f.payout.id), { request: "COMPLETED", payout: "released" });
  assert.equal(Math.round((await ownerBalance() - before) * 100), 4400);
  assert.equal((await ownerNotes(f.request.id)).filter((n) => n.title === "Rental Payment Ready").length, 1);
});

test("while the earnings hold is still running the rental is completed, the payout stays held, the owner is told the date, and the release job pays it later", async () => {
  const f = await disputedRental({ claimStatus: "SETTLED", settlement: "SETTLED", chargedDaysAgo: 1 });
  const { sent, push } = fakePush();
  const result = await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id], push });
  assert.deepEqual([result.completed, result.released, result.told], [[f.request.id], [], [f.request.id]]);
  assert.deepEqual(await state(f.request.id, f.payout.id), { request: "COMPLETED", payout: "held" });
  const [note] = (await ownerNotes(f.request.id)).filter((n) => n.type === "rental_claim_resolved");
  assert.equal(note.title, "Claim resolved");
  assert.match(note.message, /^The claim on "[^"]+" is resolved\. Your \$44\.00 in rental earnings will be available on /);
  assert.deepEqual(sent.map((p) => [p.userId, p.title, p.body, p.category]), [[ownerId, "Claim resolved", note.message, "payments"]]);
  assert.deepEqual(sent[0].data, { screen: "wallet" }, "tapping it opens the balance screen");

  const job = await releaseStrandedRentalPayouts({ onlyRequestIds: [f.request.id], now: new Date(Date.now() + 3 * DAY) });
  assert.equal(job.released, 1);
  assert.equal((await state(f.request.id, f.payout.id)).payout, "released");
});

test("a claim that is still open keeps the rental disputed and the payout held; so does an unfinished deposit release", async () => {
  const open = await disputedRental({ claimStatus: "UNDER_REVIEW" });
  const rejectedButNotReleased = await disputedRental({ claimStatus: "REJECTED", settlement: "PENDING" });
  const inFlight = await disputedRental({ claimStatus: "SETTLED", settlement: "SETTLED", extra: { depositOperationToken: "someone-is-mid-operation" } });
  const result = await completeRequestsWithResolvedClaims({ onlyRequestIds: [open.request.id, rejectedButNotReleased.request.id, inFlight.request.id] });
  assert.deepEqual(result.completed, []);
  for (const f of [open, rejectedButNotReleased, inFlight]) assert.deepEqual(await state(f.request.id, f.payout.id), { request: "DISPUTED", payout: "held" });
});

test("with two claims the rental completes only when both are resolved", async () => {
  const f = await disputedRental({ claimStatus: "SETTLED", settlement: "SETTLED" });
  const [second] = await db.insert(securityClaims).values({
    requestId: f.request.id, ownerId, borrowerId, claimType: "damage", status: "CUSTOMER_RESPONSE_PENDING", reason: "Another problem",
    evidence: ["https://example.invalid/b.jpg"], borrowerNotifiedAt: new Date(), requestedAmount: "10.00",
  }).returning();
  assert.deepEqual((await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] })).completed, []);
  await db.update(securityClaims).set({ status: "SETTLED", settlementStatus: "SETTLED" }).where(eq(securityClaims.id, second.id));
  assert.deepEqual((await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] })).completed, [f.request.id]);
});

test("repeating it changes nothing and tells the owner once", async () => {
  const f = await disputedRental({ claimStatus: "SETTLED", settlement: "SETTLED" });
  await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] });
  const again = await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] });
  assert.deepEqual(again.completed, []);
  assert.equal((await ownerNotes(f.request.id)).filter((n) => n.title === "Rental Payment Ready").length, 1);
  assert.equal(Math.round((await ownerBalance()) * 100), 4400, "paid once");
});

test("a disputed borrow whose claim was settled is completed and its item listed again, with no earnings and no notification", async () => {
  for (const claim of [{ claimStatus: "SETTLED", settlement: "SETTLED" }, { claimStatus: "REJECTED", settlement: "SETTLED" }]) {
    await db.update(items).set({ isAvailable: false }).where(eq(items.id, itemId));
    const f = await disputedRental({ ...claim, requestType: "BORROW", noPayout: true });
    const result = await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] });
    assert.deepEqual([result.completed, result.released, result.told], [[f.request.id], [], []], claim.claimStatus);
    assert.equal(await requestStatus(f.request.id), "COMPLETED", claim.claimStatus);
    assert.equal(await itemAvailable(), true, `${claim.claimStatus}: the item is listed again`);
    assert.deepEqual(await everyoneNotes(f.request.id), [], "nobody is notified");
    const [event] = await db.select().from(requestLifecycleEvents).where(eq(requestLifecycleEvents.idempotencyKey, `request-completed-after-claim-${f.request.id}`));
    assert.equal((event.details as { requestType: string }).requestType, "BORROW");
    assert.deepEqual((await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] })).completed, [], "once");
  }
});

test("a disputed borrow with a claim still open, or a deposit release unfinished, stays disputed and unavailable", async () => {
  await db.update(items).set({ isAvailable: false }).where(eq(items.id, itemId));
  const open = await disputedRental({ claimStatus: "UNDER_REVIEW", requestType: "BORROW", noPayout: true });
  const unreleased = await disputedRental({ claimStatus: "REJECTED", settlement: "PENDING", requestType: "BORROW", noPayout: true });
  const result = await completeRequestsWithResolvedClaims({ onlyRequestIds: [open.request.id, unreleased.request.id] });
  assert.deepEqual(result.completed, []);
  assert.deepEqual([await requestStatus(open.request.id), await requestStatus(unreleased.request.id)], ["DISPUTED", "DISPUTED"]);
  assert.equal(await itemAvailable(), false);
});

test("the admin's 'release the deposit to the borrower' decision still completes the rental and the release job still pays the owner", async () => {
  const f = await disputedRental({ claimStatus: "CUSTOMER_RESPONSE_PENDING", extra: { depositStatus: "authorized", depositCapturedAmount: null } });
  const fence = await claimDepositTerminalAction(f.request.id, "cancel");
  assert.equal(fence.status, "claimed");
  assert.equal(await finalizeDisputeReleaseToBorrower(fence as any, ownerId), true);
  assert.deepEqual(await state(f.request.id, f.payout.id), { request: "COMPLETED", payout: "held" });
  assert.equal((await releaseStrandedRentalPayouts({ onlyRequestIds: [f.request.id] })).released, 1);
  assert.equal((await state(f.request.id, f.payout.id)).payout, "released");
});

test("a disputed borrow with a ShareCoin hold: the coins moved once at the handoff, and completing it after the claim moves, holds and releases nothing more", async () => {
  await db.update(users).set({ shareCoins: "100" }).where(inArray(users.id, [ownerId, borrowerId]));
  const f = await disputedRental({ claimStatus: "SETTLED", settlement: "SETTLED", requestType: "BORROW", noPayout: true });
  // The borrow was accepted with 14 SC held on the borrower, and the handoff code settled that hold.
  const placed = await db.transaction((tx) => placeHold(tx, f.request.id, { kind: "BORROW", amount: 14, payerId: borrowerId, receiverId: ownerId } as never));
  assert.equal(placed.ok, true);
  assert.equal(await reservedBalance(borrowerId), 14);
  const settled = await db.transaction((tx) => settleRequestCoins(tx, { requestId: f.request.id, reason: "handoff_pin", itemName: "Drill" }));
  assert.equal(settled.paid, 14);
  const snapshot = async () => ({
    borrower: await totalBalance(borrowerId), owner: await totalBalance(ownerId), reserved: [await reservedBalance(borrowerId), await reservedBalance(ownerId)],
    holds: (await db.select().from(shareCoinHolds).where(eq(shareCoinHolds.requestId, f.request.id))).map((h) => [h.status, h.reason, h.amount]),
    ledger: (await db.select().from(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, [ownerId, borrowerId]))).length,
  });
  const afterHandoff = await snapshot();
  assert.deepEqual(afterHandoff, { borrower: 86, owner: 114, reserved: [0, 0], holds: [["SETTLED", "handoff_pin", 14]], ledger: 2 });

  // The return is reported damaged, the claim is resolved, and the borrow completes.
  assert.deepEqual((await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] })).completed, [f.request.id]);
  assert.equal(await requestStatus(f.request.id), "COMPLETED");
  // Anything that touches holds afterwards (the sweep for ended requests, a second settle at a late handoff step) finds nothing to do.
  await db.transaction((tx) => releaseHoldsOfEndedRequests(tx));
  const again = await db.transaction((tx) => settleRequestCoins(tx, { requestId: f.request.id, reason: "handoff_manual", itemName: "Drill" }));
  assert.equal(again.settled, false);
  await completeRequestsWithResolvedClaims({ onlyRequestIds: [f.request.id] });
  assert.deepEqual(await snapshot(), afterHandoff, "balances, holds and ledger are exactly as the handoff left them");
});
