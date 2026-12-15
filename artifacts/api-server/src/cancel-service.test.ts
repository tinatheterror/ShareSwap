import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  itemRequests,
  items,
  messages,
  notifications,
  pool,
  rentalPayouts,
  reputationActivities,
  userBlocks,
  users,
} from "@workspace/db";
import {
  cancelBorrowRentRequest,
  classifyDepositState,
  requestCancelledNotice,
  type CancelDeps,
} from "./cancel-service.js";
import { ensureCancellationRecord } from "./startup-migrations.js";
import { fakeStripe, noStripeCalls } from "./test-fixtures/fake-stripe.js";

const NOW = new Date("2026-10-03T19:00:00.000Z");
const UNIQUE = `cancel-service-${Date.now()}`;
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];

async function newUser(label: string, trustScore = 80) {
  const [user] = await db
    .insert(users)
    .values({
      username: `${UNIQUE}-${label}-${userIds.length}`,
      password: "x",
      emailVerified: true,
      trustScore,
      reputationLevel: "Neighbour",
      pendingRentalBalance: "0.00",
    })
    .returning({ id: users.id });
  userIds.push(user.id);
  return user.id;
}

async function newRequest(
  ownerId: number,
  borrowerId: number,
  overrides: Partial<typeof itemRequests.$inferInsert> = {},
) {
  const [item] = await db
    .insert(items)
    .values({
      ownerId,
      name: `${UNIQUE}-item-${itemIds.length}`,
      description: "Cancel test item",
      conditionRating: 4,
      photos: [],
      isLendable: true,
      isRentable: true,
      isAvailable: false,
      replacementValue: 100,
      securityDeposit: "10.00",
      lendingDuration: 7,
      shareCoinsReward: "0",
      shareCoinPrice: "7.00",
    })
    .returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db
    .insert(itemRequests)
    .values({
      itemId: item.id,
      requesterId: borrowerId,
      requestType: "BORROW",
      status: "PENDING",
      startDate: new Date("2026-10-05T00:00:00.000Z"),
      endDate: new Date("2026-10-08T00:00:00.000Z"),
      depositMethod: "in_app",
      ...overrides,
    })
    .returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { id: request.id, itemId: item.id };
}

/** A BORROW whose in-app hold is placed. */
const withHold = (overrides: Partial<typeof itemRequests.$inferInsert> = {}): Partial<typeof itemRequests.$inferInsert> => ({
  status: "DEPOSIT_CONFIRMED",
  depositPaymentIntentId: "pi_deposit_hold",
  depositStatus: "authorized",
  depositMode: "authorization",
  trustDepositAmount: "42.00",
  ...overrides,
});

const deps = (stripe: ReturnType<typeof fakeStripe>, extra: Partial<CancelDeps> = {}): CancelDeps => ({
  stripe: stripe.client as any,
  ...extra,
});

async function load(id: number) {
  const [row] = await db.select().from(itemRequests).where(eq(itemRequests.id, id));
  return row;
}
const score = async (userId: number) => {
  const [row] = await db.select({ s: users.trustScore, l: users.reputationLevel }).from(users).where(eq(users.id, userId));
  return row;
};
const activities = (userId: number, requestId: number) =>
  db.select().from(reputationActivities).where(and(eq(reputationActivities.userId, userId), eq(reputationActivities.requestId, requestId)));
const notes = (requestId: number) => db.select().from(notifications).where(eq(notifications.requestId, requestId));
const chat = (requestId: number) => db.select().from(messages).where(eq(messages.requestId, requestId));
const itemFree = async (itemId: number) => (await db.select({ a: items.isAvailable }).from(items).where(eq(items.id, itemId)))[0].a;

before(async () => {
  // users are created per test so scores never leak between them
  await ensureCancellationRecord();
});

after(async () => {
  if (requestIds.length) {
    await db.delete(rentalPayouts).where(inArray(rentalPayouts.requestId, requestIds));
    await db.delete(reputationActivities).where(inArray(reputationActivities.requestId, requestIds));
    await db.delete(messages).where(inArray(messages.requestId, requestIds));
    await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
    await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
  }
  if (userIds.length) {
    await db.delete(reputationActivities).where(inArray(reputationActivities.userId, userIds));
    await db.delete(notifications).where(inArray(notifications.userId, userIds));
  }
  if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  await pool.end();
});

// ── The rule, as a pure function of deposit state ─────────────────────────────

test("the deposit state comes from the deposit fields, not the request status", () => {
  const base = { status: "ACCEPTED", depositMethod: "in_app", depositPaymentIntentId: null, depositStatus: null, depositMode: null } as const;
  assert.equal(classifyDepositState({ ...base, status: "PENDING" }), "none");
  assert.equal(classifyDepositState(base), "unpaid");
  assert.equal(classifyDepositState({ ...base, depositMethod: "in_person" }), "in_person");
  assert.equal(classifyDepositState({ ...base, depositPaymentIntentId: "pi_x", depositStatus: "authorized" }), "authorized");
  // Same status, different deposit: a status alone never decides.
  assert.equal(classifyDepositState({ ...base, status: "DEPOSIT_CONFIRMED", depositMethod: "in_person" }), "in_person");
  assert.equal(classifyDepositState({ ...base, depositPaymentIntentId: "pi_x", depositStatus: "held", depositMode: "refundable_charge" }), "charged");
  // A hold that was already released, or failed, is not a deposit.
  assert.equal(classifyDepositState({ ...base, depositPaymentIntentId: "pi_x", depositStatus: "released" }), "unpaid");
});

test("the cancellation notice names a gift, swap or rental by what it is, and a borrow by who cancelled it", () => {
  assert.equal(requestCancelledNotice("GIFT", "Yeti water bottle", "The borrower"), '"Yeti water bottle" gift request cancelled');
  assert.equal(requestCancelledNotice("SWAP", "Yeti water bottle", "The owner"), '"Yeti water bottle" swap request cancelled');
  assert.equal(requestCancelledNotice("RENT", "Yeti water bottle", "The owner"), '"Yeti water bottle" rental request cancelled');
  assert.equal(requestCancelledNotice("BORROW", "Yeti water bottle", "The borrower"), '"Yeti water bottle" — the borrower cancelled the request.');
});

// ── Free cancels ──────────────────────────────────────────────────────────────

test("a cancelled rental request tells the other person in the rental's own words", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id, itemId } = await newRequest(owner, renter, { requestType: "RENT" });
  const result = await cancelBorrowRentRequest({ requestId: id, actorId: renter }, deps(fakeStripe()), NOW);
  assert.equal(result.status, 200);
  const [item] = await db.select({ name: items.name }).from(items).where(eq(items.id, itemId));
  const toOwner = (await notes(id)).filter((n) => n.userId === owner);
  assert.equal(toOwner[0].message, `"${item.name}" rental request cancelled`);
});

test("PENDING: cancels free, with no Stripe call, no penalty and the other person told", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id, itemId } = await newRequest(owner, borrower);
  const stripe = fakeStripe();

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.equal(result.body.message, "Request cancelled.");
  assert.deepEqual((result.body.outcome as any), {
    deposit: "none", depositAmount: null, platformFeeRefunded: null, rentalRefunded: null, processingFeeKept: null,
  });
  assert.deepEqual(stripe.calls, noStripeCalls);
  assert.equal((await load(id)).status, "CANCELLED");
  assert.equal(await itemFree(itemId), true);
  assert.deepEqual(await activities(borrower, id), []);
  assert.equal((await score(borrower)).s, 80);
  const toOwner = (await notes(id)).filter((n) => n.userId === owner);
  assert.deepEqual(toOwner.map((n) => n.type), ["request_cancelled"]);
  assert.match(toOwner[0].message, /the borrower cancelled the request/);
  const events = (await chat(id)).filter((m) => (m.metadata as any)?.eventType === "request_cancelled");
  assert.equal(events.length, 1);
  assert.equal((events[0].metadata as any).cancelledByRole, "requester");
});

test("ACCEPTED with no deposit paid is free: nothing was charged", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, { status: "ACCEPTED" });
  const stripe = fakeStripe();

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.equal(result.body.message, "Request cancelled. Nothing was charged.");
  assert.deepEqual(stripe.calls, noStripeCalls);
  assert.deepEqual(await activities(borrower, id), []);
});

test("an in-person BORROW cancels with no Stripe call and no penalty, even from DEPOSIT_CONFIRMED", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, { status: "DEPOSIT_CONFIRMED", depositMethod: "in_person" });
  const stripe = fakeStripe();

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.equal(result.body.message, "Request cancelled. No payment was involved.");
  assert.equal((result.body.outcome as any).deposit, "in_person");
  assert.deepEqual(stripe.calls, noStripeCalls);
  assert.deepEqual(await activities(borrower, id), []);
  assert.equal((await score(borrower)).s, 80);
  assert.equal((await load(id)).depositStatus, null);
});

// ── No penalty, no acknowledgment ─────────────────────────────────────────────

test("a placed hold cancels in one call: the hold is released (never captured), and nothing happens to anyone's score", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower", 80);
  const { id } = await newRequest(owner, borrower, withHold());
  const stripe = fakeStripe();

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(result.status, 200, "no 409, no acknowledgment step");
  assert.equal(result.body.alreadyCancelled, false);
  assert.deepEqual((result.body.outcome as any), {
    deposit: "hold_released", depositAmount: 42, platformFeeRefunded: null, rentalRefunded: null, processingFeeKept: null,
  });
  assert.equal(result.body.message, "Request cancelled. Your $42 deposit hold was released. You were not charged.");
  assert.deepEqual((result.body.request as any).cancelledFromStatus, "DEPOSIT_CONFIRMED");

  assert.deepEqual(stripe.calls.cancel, [{ id: "pi_deposit_hold", options: { idempotencyKey: `cancel-${id}-pi_deposit_hold` } }]);
  assert.deepEqual(stripe.calls.capture, []);
  assert.deepEqual(stripe.calls.create, []);

  const row = await load(id);
  assert.equal(row.status, "CANCELLED");
  assert.equal(row.depositStatus, "released");
  assert.equal(row.depositOperationToken, null);
  assert.equal(row.cancelledWithPenalty, false, "the old penalty flag is never set again");

  assert.equal((await score(borrower)).s, 80, "the trust score is untouched");
  assert.deepEqual(await activities(borrower, id), [], "no cancel_after_deposit history row");
  assert.deepEqual((await notes(id)).filter((n) => n.type === "trust_score_changed"), [], "no Trust Score notification");

  const released = (await chat(id)).filter((m) => (m.metadata as any)?.eventType === "deposit_released");
  assert.equal(released.length, 1);
  assert.match(released[0].content ?? "", /Deposit hold released/);
});

test("a deposit authorized between the tap and the request is simply released: there is nothing to challenge", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, { status: "ACCEPTED" });
  const stripe = fakeStripe();

  await db.update(itemRequests).set(withHold()).where(eq(itemRequests.id, id));
  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.equal((await load(id)).status, "CANCELLED");
  assert.deepEqual(stripe.calls.cancel.map((c) => c.id), ["pi_deposit_hold"]);
});

// ── Double cancel ─────────────────────────────────────────────────────────────

test("a second cancel does nothing: no second refund, notification or message", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower", 80);
  const { id } = await newRequest(owner, borrower, withHold({ platformFeeChargeId: "pi_platform_fee" }));
  const stripe = fakeStripe({ refundAmounts: { pi_platform_fee: 350 } });

  const first = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);
  assert.equal(first.status, 200);
  const before = { notes: (await notes(id)).length, chat: (await chat(id)).length, refunds: stripe.calls.refunds.length, cancels: stripe.calls.cancel.length };

  for (const actor of [borrower, owner]) {
    const again = await cancelBorrowRentRequest({ requestId: id, actorId: actor }, deps(stripe), NOW);
    assert.equal(again.status, 200);
    assert.equal(again.body.alreadyCancelled, true);
    assert.equal(again.body.outcome, null);
    assert.equal(again.body.message, "This request was already cancelled.");
  }

  assert.deepEqual(
    { notes: (await notes(id)).length, chat: (await chat(id)).length, refunds: stripe.calls.refunds.length, cancels: stripe.calls.cancel.length },
    before,
  );
  assert.equal((await activities(borrower, id)).length, 0);
  assert.equal((await score(borrower)).s, 80);
});

test("two cancels at once act once", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower", 80);
  const { id } = await newRequest(owner, borrower, withHold());
  const stripe = fakeStripe();

  const results = await Promise.all([
    cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW),
    cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW),
  ]);

  // One does the cancel; the other either sees it already cancelled (200) or backs off while it runs (409).
  for (const r of results) assert.ok(r.status === 200 || r.status === 409, `unexpected ${r.status}`);
  assert.equal(results.filter((r) => r.status === 200 && r.body.alreadyCancelled === false).length, 1);
  assert.equal(stripe.calls.cancel.length, 1);
  assert.equal((await score(borrower)).s, 80);
});

// ── Refunds: what exists is what is refunded ──────────────────────────────────

test("a waived-fee BORROW refunds only the deposit", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, withHold({ platformFeeChargeId: null }));
  const stripe = fakeStripe();

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds, []);
  assert.deepEqual(stripe.calls.cancel.map((c) => c.id), ["pi_deposit_hold"]);
});

test("a BORROW with a platform fee refunds the fee as a payment_intent and releases the hold", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, withHold({ platformFeeChargeId: "pi_platform_fee" }));
  const stripe = fakeStripe({ refundAmounts: { pi_platform_fee: 350 } });

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.deepEqual(stripe.calls.refunds, [
    { params: { payment_intent: "pi_platform_fee" }, options: { idempotencyKey: `cancel-refund-${id}-pi_platform_fee` } },
  ]);
  assert.deepEqual(stripe.calls.cancel.map((c) => c.id), ["pi_deposit_hold"]);
  assert.equal((result.body.outcome as any).platformFeeRefunded, 3.5);
  assert.match(String(result.body.message), /^Request cancelled\. Your \$3\.50 platform fee was refunded to your card\. Your \$42 deposit hold was released\. You were not charged\. It may take 5–10 business days to appear\.$/);
});

// A rental: the rental payment is its own PaymentIntent (rental + processing fee), held on the payout. The renter forfeits only the fee.
async function rentWithFee(owner: number, renter: number, extra: Partial<typeof itemRequests.$inferInsert> = {}) {
  await db.update(users).set({ pendingRentalBalance: "9.50" }).where(eq(users.id, owner));
  const { id, itemId } = await newRequest(owner, renter, withHold({
    requestType: "RENT", platformFeeChargeId: "pi_platform_fee", trustDepositAmount: "30.00", rentalAmount: "10.00", rentalProcessingFee: "1.00", ...extra,
  }));
  await db.insert(rentalPayouts).values({
    userId: owner, requestId: id, amount: "10.00", rentalAmount: "10.00", netAmount: "9.50", status: "held", stripePaymentIntentId: "pi_rent_fee",
  });
  return { id, itemId };
}

test("RENT, the renter cancels: the hold, the platform fee and the RENTAL are given back, the processing fee is kept, the payout is voided", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id } = await rentWithFee(owner, renter);
  const stripe = fakeStripe({ refundAmounts: { pi_platform_fee: 50 } });

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: renter }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_rent_fee", amount: 1000 }, { payment_intent: "pi_platform_fee" }]);
  assert.equal(stripe.calls.refunds[0].options?.idempotencyKey, `cancel-refund-${id}-pi_rent_fee-rental-only`);
  assert.deepEqual(stripe.calls.cancel.map((c) => c.id), ["pi_deposit_hold"]);
  assert.deepEqual(stripe.calls.capture, []);
  assert.deepEqual(
    [(result.body.outcome as any).rentalRefunded, (result.body.outcome as any).platformFeeRefunded, (result.body.outcome as any).depositAmount, (result.body.outcome as any).processingFeeKept],
    [10, 0.5, 30, 1],
  );
  assert.match(String(result.body.message), /The \$1 processing fee is not refunded\. It may take 5–10 business days to appear\.$/);
  const [payout] = await db.select().from(rentalPayouts).where(eq(rentalPayouts.requestId, id));
  assert.equal(payout.status, "cancelled");
  const [ownerRow] = await db.select({ p: users.pendingRentalBalance }).from(users).where(eq(users.id, owner));
  assert.equal(Number(ownerRow.p), 0);
});

test("RENT, the owner cancels: the renter gets everything back, the processing fee included (the whole rental payment is refunded)", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id } = await rentWithFee(owner, renter);
  const stripe = fakeStripe({ refundAmounts: { pi_rent_fee: 1100, pi_platform_fee: 50 } });

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_rent_fee" }, { payment_intent: "pi_platform_fee" }], "no amount: the whole payment");
  assert.equal(stripe.calls.refunds[0].options?.idempotencyKey, `cancel-refund-${id}-pi_rent_fee`);
  assert.equal((result.body.outcome as any).rentalRefunded, 11);
  assert.equal((result.body.outcome as any).processingFeeKept, null);
  assert.doesNotMatch(String(result.body.message), /not refunded/);
});

test("RENT, a block lies between the two: either person cancels and the renter gets everything back, the fee included", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id } = await rentWithFee(owner, renter);
  await db.insert(userBlocks).values({ blockerId: renter, blockedId: owner });
  const stripe = fakeStripe({ refundAmounts: { pi_rent_fee: 1100, pi_platform_fee: 50 } });

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: renter }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_rent_fee" }, { payment_intent: "pi_platform_fee" }]);
  assert.equal((result.body.outcome as any).processingFeeKept, null);
  await db.delete(userBlocks).where(eq(userBlocks.blockerId, renter));
});

// A refundable charge is one payment of deposit + processing fee. 42 + 3.15 = 45.15 charged.
const refundableCharge = (extra: Partial<typeof itemRequests.$inferInsert> = {}) =>
  withHold({ depositMode: "refundable_charge", depositStatus: "held", depositPaymentIntentId: "pi_refundable", ...extra });
const chargedIntent = { pi_refundable: { amount: 4515, metadata: { depositAmount: "42", processingFee: "3.15" } } };

test("a refundable-charge BORROW, the borrower cancels: only the deposit is refunded, the processing fee stays, nothing is cancelled or captured", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, refundableCharge());
  const stripe = fakeStripe({ intents: chargedIntent });
  stripe.intentStatus.set("pi_refundable", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_refundable", amount: 4200 }]);
  assert.equal(stripe.calls.refunds[0].options?.idempotencyKey, `refundable-deposit-release-${id}-pi_refundable-deposit-only`);
  assert.deepEqual(stripe.calls.cancel, []);
  assert.deepEqual(stripe.calls.capture, []);
  assert.equal((result.body.outcome as any).deposit, "charge_refunded");
  assert.equal((result.body.outcome as any).processingFeeKept, 3.15);
  assert.equal(((await chat(id)).find((m) => (m.metadata as any)?.eventType === "deposit_released")!.metadata as any).processingFeeRefunded, undefined, "the fee was kept: the stamp does not claim it came back");
  assert.match(String(result.body.message), /^Request cancelled\. Your \$42 deposit was refunded to your card\./);
  assert.match(String(result.body.message), /The \$3\.15 processing fee is not refunded\. It may take 5–10 business days to appear\.$/);
  assert.match((await chat(id)).find((m) => (m.metadata as any)?.eventType === "deposit_released")!.content ?? "", /Deposit refunded\. It may take 5–10 business days/);
});

test("a refundable-charge BORROW, the owner cancels: the borrower gets the whole payment back, the processing fee included", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, refundableCharge());
  const stripe = fakeStripe({ intents: chargedIntent });
  stripe.intentStatus.set("pi_refundable", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_refundable" }], "no amount: the whole 45.15");
  assert.equal(stripe.calls.refunds[0].options?.idempotencyKey, `refundable-deposit-release-${id}-pi_refundable`);
  assert.equal((result.body.outcome as any).processingFeeKept, null);
  assert.match(String(result.body.message), /The borrower's \$42 refundable deposit was refunded to their card\.$/);
  const stamp = (await chat(id)).find((m) => (m.metadata as any)?.eventType === "deposit_released")!;
  assert.match(stamp.content ?? "", /^✅ Deposit and processing fee refunded\. It may take 5–10 business days to show on your card\.$/);
  assert.equal((stamp.metadata as any).processingFeeRefunded, true);
  assert.equal((stamp.metadata as any).rentalFeeRefunded, undefined, "a borrow has no rental fee");
});

test("a refundable charge that carries no fee (waived, or from before the fee) is refunded whole even when the borrower cancels", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, refundableCharge());
  const stripe = fakeStripe({ intents: { pi_refundable: { amount: 4200, metadata: { depositAmount: "42" } } } });
  stripe.intentStatus.set("pi_refundable", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_refundable" }]);
  assert.equal((result.body.outcome as any).processingFeeKept, null);
  const stamp = (await chat(id)).find((m) => (m.metadata as any)?.eventType === "deposit_released")!;
  assert.match(stamp.content ?? "", /^✅ Deposit refunded\. It may take/, "no fee in the payment, so none to announce");
  assert.equal((stamp.metadata as any).processingFeeRefunded, undefined);
});

// A RENT whose deposit was CHARGED is one payment of deposit + rental + processing fee: 30 + 10 + 1.50 = 41.50. The owner's held payout
// points at the same payment, so the rental comes back with the deposit release and there is no separate rental refund.
async function combinedRent(owner: number, renter: number) {
  await db.update(users).set({ pendingRentalBalance: "9.50" }).where(eq(users.id, owner));
  const { id } = await newRequest(owner, renter, refundableCharge({
    requestType: "RENT", depositPaymentIntentId: "pi_combined", trustDepositAmount: "30.00", rentalAmount: "10.00", rentalProcessingFee: "1.50", platformFeeChargeId: "pi_platform_fee",
  }));
  await db.insert(rentalPayouts).values({
    userId: owner, requestId: id, amount: "10.00", rentalAmount: "10.00", netAmount: "9.50", status: "held", stripePaymentIntentId: "pi_combined",
  });
  const intents = { pi_combined: { amount: 4150, metadata: { type: "refundable_security_deposit", depositAmount: "30", rentalAmount: "10", rentalAmountCharged: "10", processingFee: "1.5" } } };
  return { id, intents };
}

test("a RENT with a charged deposit, the renter cancels: deposit + rental are refunded from the one payment, the processing fee stays, the payout is voided", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id, intents } = await combinedRent(owner, renter);
  const stripe = fakeStripe({ intents, refundAmounts: { pi_platform_fee: 50 } });
  stripe.intentStatus.set("pi_combined", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: renter }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_platform_fee" }, { payment_intent: "pi_combined", amount: 4000 }],
    "one refund of the combined payment (deposit 30 + rental 10), never a second refund of it as a 'rental payment'");
  assert.equal(stripe.calls.refunds[1].options?.idempotencyKey, `refundable-deposit-release-${id}-pi_combined-deposit-rental`);
  assert.deepEqual(stripe.calls.cancel, []);
  assert.deepEqual(stripe.calls.capture, []);
  const outcome = result.body.outcome as any;
  assert.equal(outcome.deposit, "charge_refunded");
  assert.equal(outcome.rentalRefunded, 10);
  assert.equal(outcome.processingFeeKept, 1.5);
  assert.match(String(result.body.message), /The \$1\.50 processing fee is not refunded\. It may take 5–10 business days to appear\.$/);
  const [payout] = await db.select().from(rentalPayouts).where(eq(rentalPayouts.requestId, id));
  assert.equal(payout.status, "cancelled");
  const [ownerRow] = await db.select({ p: users.pendingRentalBalance }).from(users).where(eq(users.id, owner));
  assert.equal(Number(ownerRow.p), 0);
});

test("a RENT with a charged deposit, the owner cancels: the whole combined payment comes back, the fee included", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id, intents } = await combinedRent(owner, renter);
  const stripe = fakeStripe({ intents, refundAmounts: { pi_platform_fee: 50 } });
  stripe.intentStatus.set("pi_combined", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_platform_fee" }, { payment_intent: "pi_combined" }], "no amount: the whole 41.50");
  assert.equal(stripe.calls.refunds[1].options?.idempotencyKey, `refundable-deposit-release-${id}-pi_combined`);
  const outcome = result.body.outcome as any;
  assert.equal(outcome.rentalRefunded, 10);
  assert.equal(outcome.processingFeeKept, null);
  assert.doesNotMatch(String(result.body.message), /not refunded/);
});

test("a RENT with a charged deposit, the owner cancels: the renter's chat stamp says the rental fee, deposit and processing fee were refunded", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id, intents } = await combinedRent(owner, renter);
  const stripe = fakeStripe({ intents, refundAmounts: { pi_platform_fee: 50 } });
  stripe.intentStatus.set("pi_combined", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  const stamp = (await chat(id)).find((m) => (m.metadata as any)?.eventType === "deposit_released")!;
  assert.equal(stamp.content, "✅ Rental fee, deposit and processing fee refunded. It may take 5–10 business days to show on your card.");
  assert.equal((stamp.metadata as any).processingFeeRefunded, true);
  assert.equal((stamp.metadata as any).rentalFeeRefunded, true);
});

test("a RENT with a charged deposit, the renter cancels: the stamp says the rental fee and deposit were refunded (the processing fee is kept)", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id, intents } = await combinedRent(owner, renter);
  const stripe = fakeStripe({ intents, refundAmounts: { pi_platform_fee: 50 } });
  stripe.intentStatus.set("pi_combined", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: renter }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  const stamp = (await chat(id)).find((m) => (m.metadata as any)?.eventType === "deposit_released")!;
  assert.equal(stamp.content, "✅ Rental fee and deposit refunded. It may take 5–10 business days to show on your card.");
  assert.equal((stamp.metadata as any).rentalFeeRefunded, true);
  assert.equal((stamp.metadata as any).processingFeeRefunded, undefined, "the renter forfeited the processing fee");
});

test("a RENT with a charged deposit, a block lies between the two: the whole combined payment comes back to the renter", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id, intents } = await combinedRent(owner, renter);
  await db.insert(userBlocks).values({ blockerId: renter, blockedId: owner });
  const stripe = fakeStripe({ intents, refundAmounts: { pi_platform_fee: 50 } });
  stripe.intentStatus.set("pi_combined", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: renter }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_platform_fee" }, { payment_intent: "pi_combined" }]);
  assert.equal((result.body.outcome as any).processingFeeKept, null);
  await db.delete(userBlocks).where(eq(userBlocks.blockerId, renter));
});

test("a RENT charged before the payments were combined (a bare deposit payment and a separate rental payment) still cancels as it did", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  await db.update(users).set({ pendingRentalBalance: "9.50" }).where(eq(users.id, owner));
  const { id } = await newRequest(owner, renter, refundableCharge({ requestType: "RENT", depositPaymentIntentId: "pi_legacy_dep", trustDepositAmount: "30.00", rentalAmount: "10.00", rentalProcessingFee: "1.50" }));
  await db.insert(rentalPayouts).values({ userId: owner, requestId: id, amount: "10.00", rentalAmount: "10.00", netAmount: "9.50", status: "held", stripePaymentIntentId: "pi_legacy_rent" });
  // The bare deposit payment carried the rental and fee forward in its metadata, but the rental is NOT in it (no rentalAmountCharged).
  const stripe = fakeStripe({ intents: { pi_legacy_dep: { amount: 3000, metadata: { type: "refundable_security_deposit", depositAmount: "30", rentalAmount: "10", processingFee: "1.5" } } } });
  stripe.intentStatus.set("pi_legacy_dep", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: renter }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.deepEqual(stripe.calls.refunds.map((c) => c.params), [{ payment_intent: "pi_legacy_rent", amount: 1000 }, { payment_intent: "pi_legacy_dep" }],
    "the separate rental payment is refunded without its fee; the bare deposit payment is refunded whole");
});

// ── A failed Stripe call changes nothing; the retry completes ─────────────────

test("the fee refund succeeds and the deposit release fails: nothing changes, then a retry completes", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower", 80);
  const { id } = await newRequest(owner, borrower, withHold({ platformFeeChargeId: "pi_platform_fee" }));
  let depositDown = true;
  const stripe = fakeStripe({ failCancel: () => depositDown });

  const failed = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(failed.status, 502);
  assert.equal(failed.body.code, "REFUND_FAILED");
  assert.equal(failed.body.retryable, true);
  assert.equal(stripe.calls.refunds.length, 1, "the fee refund went out before the deposit release failed");
  const row = await load(id);
  assert.equal(row.status, "DEPOSIT_CONFIRMED");
  assert.equal(row.depositStatus, "authorized");
  assert.equal(row.depositOperationToken, null);
  assert.equal(row.depositRenewalStatus, null);
  assert.deepEqual(await activities(borrower, id), []);
  assert.equal((await score(borrower)).s, 80);
  assert.deepEqual(await notes(id), []);
  assert.deepEqual(await chat(id), []);

  depositDown = false;
  const retry = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);

  assert.equal(retry.status, 200);
  assert.equal(stripe.calls.refunds.length, 2);
  assert.equal(stripe.calls.refunds[0].options?.idempotencyKey, stripe.calls.refunds[1].options?.idempotencyKey, "same key: Stripe replays instead of refunding twice");
  assert.deepEqual(stripe.calls.cancel.map((c) => c.id), ["pi_deposit_hold"]);
  assert.equal((await load(id)).status, "CANCELLED");
  assert.equal((await score(borrower)).s, 80);
});

test("a refund failure leaves everything unchanged too, and the retry goes through", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower", 80);
  const { id } = await newRequest(owner, borrower, withHold({ platformFeeChargeId: "pi_platform_fee" }));
  let down = true;
  const stripe = fakeStripe({ failRefund: () => down });

  const failed = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);
  assert.equal(failed.status, 502);
  assert.equal(stripe.calls.cancel.length, 0, "the hold is untouched when the fee refund fails");
  assert.equal((await load(id)).status, "DEPOSIT_CONFIRMED");
  assert.deepEqual(await activities(borrower, id), []);

  down = false;
  assert.equal((await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW)).status, 200);
});

// ── Owner cancel ──────────────────────────────────────────────────────────────

test("an owner who cancels after the borrower's hold loses 5 trust points, is told, and the borrower is made whole and keeps their score", async () => {
  const owner = await newUser("owner", 120);
  const borrower = await newUser("borrower", 80);
  const { id } = await newRequest(owner, borrower, withHold({ platformFeeChargeId: "pi_platform_fee" }));
  const stripe = fakeStripe({ refundAmounts: { pi_platform_fee: 350 } });

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW);

  assert.equal(result.status, 200, "no 409 for the owner either");
  assert.equal((await score(owner)).s, 115, "the owner loses 5");
  assert.equal((await score(borrower)).s, 80, "the borrower loses nothing");
  assert.deepEqual(stripe.calls.cancel.map((c) => c.id), ["pi_deposit_hold"]);
  assert.equal(stripe.calls.refunds.length, 1);
  assert.match(String(result.body.message), /^Request cancelled\. The borrower's \$42 deposit hold was released\. The borrower's \$3\.50 platform fee was refunded\.$/);
  const toBorrower = (await notes(id)).filter((n) => n.userId === borrower);
  assert.match(toBorrower[0].message, /the owner cancelled the request/);
  assert.equal((await chat(id)).find((m) => (m.metadata as any)?.eventType === "request_cancelled")!.senderId, owner);
  const acts = await activities(owner, id);
  assert.deepEqual(acts.map((a) => [a.activityType, a.points]), [["cancel_after_deposit", -5]]);
  assert.deepEqual(await activities(borrower, id), []);
  const toOwner = (await notes(id)).filter((n) => n.userId === owner && n.type === "trust_score_changed");
  assert.equal(toOwner.length, 1);
  assert.equal(toOwner[0].title, "Trust score −5");
  assert.equal(toOwner[0].message, "Trust score −5 for cancelling after the deposit was paid.");
  assert.deepEqual((await notes(id)).filter((n) => n.userId === borrower && n.type === "trust_score_changed"), [], "the borrower is not told about the owner's penalty");
  assert.equal((await load(id)).cancelledWithPenalty, true);
});

test("an owner who cancels a rental after the deposit was charged loses 5; cancelling again changes nothing", async () => {
  const owner = await newUser("owner", 120);
  const renter = await newUser("renter", 80);
  const { id } = await newRequest(owner, renter, withHold({ requestType: "RENT", depositMode: "refundable_charge", depositStatus: "held", depositPaymentIntentId: "pi_refundable" }));
  const stripe = fakeStripe();
  stripe.intentStatus.set("pi_refundable", "succeeded");

  assert.equal((await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW)).status, 200);
  const again = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW);
  assert.equal(again.body.alreadyCancelled, true);
  assert.equal((await score(owner)).s, 115, "once");
  assert.equal((await activities(owner, id)).length, 1);
  assert.equal((await notes(id)).filter((n) => n.type === "trust_score_changed").length, 1);
});

test("the owner's penalty stops at the floor: a score that cannot fall loses nothing and is told nothing", async () => {
  const owner = await newUser("owner", 3);
  const borrower = await newUser("borrower", 80);
  const a = await newRequest(owner, borrower, withHold());
  await cancelBorrowRentRequest({ requestId: a.id, actorId: owner }, deps(fakeStripe()), NOW);
  const low = await score(owner);
  assert.ok(low.s !== null && low.s >= 0 && low.s < 3, "clamped by the floor, never below it");
  const floored = await newUser("floored", 0);
  const b = await newRequest(floored, borrower, withHold());
  const result = await cancelBorrowRentRequest({ requestId: b.id, actorId: floored }, deps(fakeStripe()), NOW);
  assert.equal(result.status, 200);
  assert.equal((await score(floored)).s, 0);
  assert.deepEqual(await activities(floored, b.id), []);
  assert.deepEqual((await notes(b.id)).filter((n) => n.type === "trust_score_changed"), []);
});

test("no penalty for an owner who cancels before the deposit is paid, or when the deposit is in person", async () => {
  const owner = await newUser("owner", 120);
  const borrower = await newUser("borrower", 80);
  const unpaid = await newRequest(owner, borrower, { status: "ACCEPTED" });
  const inPerson = await newRequest(owner, borrower, { status: "DEPOSIT_CONFIRMED", depositMethod: "in_person" });
  const pending = await newRequest(owner, borrower, { status: "PENDING" });
  for (const r of [unpaid, inPerson, pending]) {
    const result = await cancelBorrowRentRequest({ requestId: r.id, actorId: owner }, deps(fakeStripe()), NOW);
    assert.equal(result.status, 200);
    assert.deepEqual(await activities(owner, r.id), []);
    assert.deepEqual((await notes(r.id)).filter((n) => n.type === "trust_score_changed"), []);
    assert.equal((await load(r.id)).cancelledWithPenalty, false);
  }
  assert.equal((await score(owner)).s, 120);
});

test("an owner who cancels after the deposit loses nothing when a block lies between them", async () => {
  const owner = await newUser("owner", 120);
  const borrower = await newUser("borrower", 80);
  const { id } = await newRequest(owner, borrower, withHold());
  await db.insert(userBlocks).values({ blockerId: borrower, blockedId: owner });
  try {
    const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(fakeStripe()), NOW);
    assert.equal(result.status, 200);
    assert.equal((await score(owner)).s, 120);
    assert.deepEqual(await activities(owner, id), []);
    assert.equal((await load(id)).cancelledWithPenalty, false);
  } finally {
    await db.delete(userBlocks).where(inArray(userBlocks.blockerId, [borrower]));
  }
});

test("an owner can cancel an accepted request before any deposit, free", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, { status: "ACCEPTED" });
  const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(fakeStripe()), NOW);
  assert.equal(result.status, 200);
  assert.equal((result.body.outcome as any).processingFeeKept, null);
});

test("a borrower's score never moves on a cancel, whatever the score and the deposit (only an owner's cancel after payment costs points)", async () => {
  const owner = await newUser("owner");
  for (const startScore of [0, 3, 52, 98]) {
    const borrower = await newUser("borrower", startScore);
    const { id } = await newRequest(owner, borrower, withHold({ trustDiscountPercentage: 40 }));
    const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(fakeStripe()), NOW);
    assert.equal(result.status, 200);
    assert.equal((await score(borrower)).s, startScore);
    assert.deepEqual(await activities(borrower, id), []);
    assert.deepEqual((await notes(id)).filter((n) => n.type === "trust_score_changed"), []);
    assert.equal((await load(id)).trustDiscountPercentage, 40, "the cancelled request keeps the discount it was priced with");
  }
});

// ── Guards ────────────────────────────────────────────────────────────────────

test("HANDOFF_CONFIRMED, in-progress, expired and strangers are all refused without touching anything", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const stranger = await newUser("stranger");
  const stripe = fakeStripe();

  const handoff = await newRequest(owner, borrower, withHold({ status: "HANDOFF_CONFIRMED" }));
  const r1 = await cancelBorrowRentRequest({ requestId: handoff.id, actorId: borrower }, deps(stripe), NOW);
  assert.equal(r1.status, 409);
  assert.equal(r1.body.code, "HANDOFF_ALREADY_CONFIRMED");

  for (const status of ["IN_PROGRESS", "EXPIRED", "COMPLETED", "DECLINED"]) {
    const r = await newRequest(owner, borrower, { status });
    const res = await cancelBorrowRentRequest({ requestId: r.id, actorId: borrower }, deps(stripe), NOW);
    assert.equal(res.status, 400, status);
    assert.equal(res.body.code, "INVALID_STATUS");
    assert.equal(res.body.currentStatus, status);
  }

  const open = await newRequest(owner, borrower, withHold());
  assert.equal((await cancelBorrowRentRequest({ requestId: open.id, actorId: stranger }, deps(stripe), NOW)).status, 403);
  assert.equal((await cancelBorrowRentRequest({ requestId: 2_147_000_000, actorId: borrower }, deps(stripe), NOW)).status, 404);
  assert.equal((await load(open.id)).status, "DEPOSIT_CONFIRMED");
  assert.deepEqual(stripe.calls, noStripeCalls);
});

test("an unknown reason is rejected; a known one is accepted", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower);
  const bad = await cancelBorrowRentRequest({ requestId: id, actorId: borrower, reason: "because" }, deps(fakeStripe()), NOW);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "INVALID_REASON");
  assert.equal((await load(id)).status, "PENDING");
  assert.equal((await cancelBorrowRentRequest({ requestId: id, actorId: borrower, reason: "changed_plans" }, deps(fakeStripe()), NOW)).status, 200);
});

test("a deposit operation already in flight makes the cancel back off with BUSY", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, withHold({ depositRenewalStatus: "terminal_action", depositOperationToken: "someone-else", depositOperationType: "capture" }));
  const stripe = fakeStripe();
  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(stripe), NOW);
  assert.equal(result.status, 409);
  assert.equal(result.body.code, "BUSY");
  assert.deepEqual(stripe.calls, noStripeCalls);
  assert.equal((await load(id)).status, "DEPOSIT_CONFIRMED");
});

test("the item is freed and availability subscribers and the other person are told after the commit", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id, itemId } = await newRequest(owner, borrower, { status: "ACCEPTED" });
  const freed: number[] = [];
  const pushed: number[] = [];
  const result = await cancelBorrowRentRequest(
    { requestId: id, actorId: borrower },
    deps(fakeStripe(), { onItemFreed: (i) => void freed.push(i), push: (u) => void pushed.push(u) }),
    NOW,
  );
  assert.equal(result.status, 200);
  assert.deepEqual(freed, [itemId]);
  assert.deepEqual(pushed, [owner]);
});

test("a RENT with a charged deposit, a block lies between the two: the stamp names the rental fee, deposit and processing fee, whoever cancels", async () => {
  for (const who of ["renter", "owner"] as const) {
    const owner = await newUser("owner");
    const renter = await newUser("renter");
    const { id, intents } = await combinedRent(owner, renter);
    await db.insert(userBlocks).values({ blockerId: renter, blockedId: owner });
    const stripe = fakeStripe({ intents, refundAmounts: { pi_platform_fee: 50 } });
    stripe.intentStatus.set("pi_combined", "succeeded");

    const result = await cancelBorrowRentRequest({ requestId: id, actorId: who === "renter" ? renter : owner }, deps(stripe), NOW);

    assert.equal(result.status, 200);
    const stamp = (await chat(id)).find((m) => (m.metadata as any)?.eventType === "deposit_released")!;
    assert.equal(stamp.content, "✅ Rental fee, deposit and processing fee refunded. It may take 5–10 business days to show on your card.");
    await db.delete(userBlocks).where(eq(userBlocks.blockerId, renter));
  }
});

// ── The refund banner: the renter or borrower sees it (never the owner), with the amounts that really went back ──

const cancelEvent = async (id: number) => (await chat(id)).find((m) => (m.metadata as any)?.eventType === "request_cancelled")!;

test("RENT with a charged deposit, the owner cancels: the renter's cancellation event carries the banner, and the owner's own message says renter", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id, intents } = await combinedRent(owner, renter);
  const stripe = fakeStripe({ intents, refundAmounts: { pi_platform_fee: 50 } });
  stripe.intentStatus.set("pi_combined", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW);

  assert.equal(result.status, 200);
  assert.equal(
    ((await cancelEvent(id)).metadata as any).refundBanner,
    "Request cancelled. Your $10 rental fee, $30 deposit, $1.50 processing fee and $0.50 platform fee were refunded to your card. It may take 5–10 business days to appear.",
  );
  assert.match(String(result.body.message), /The renter's \$10 rental payment was refunded\./);
  assert.doesNotMatch(String(result.body.message), /borrower/);
});

test("RENT with a charged deposit, the renter cancels: the banner is the response, the processing fee is kept and says so", async () => {
  const owner = await newUser("owner");
  const renter = await newUser("renter");
  const { id, intents } = await combinedRent(owner, renter);
  const stripe = fakeStripe({ intents, refundAmounts: { pi_platform_fee: 50 } });
  stripe.intentStatus.set("pi_combined", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: renter }, deps(stripe), NOW);

  const banner = "Request cancelled. Your $10 rental fee, $30 deposit and $0.50 platform fee were refunded to your card. The $1.50 processing fee is not refunded. It may take 5–10 business days to appear.";
  assert.equal(result.body.message, banner);
  assert.equal(((await cancelEvent(id)).metadata as any).refundBanner, banner);
});

test("a refundable-charge BORROW, the owner cancels: the borrower's banner names the deposit and processing fee, and the owner's message says borrower", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, refundableCharge());
  const stripe = fakeStripe({ intents: chargedIntent });
  stripe.intentStatus.set("pi_refundable", "succeeded");

  const result = await cancelBorrowRentRequest({ requestId: id, actorId: owner }, deps(stripe), NOW);

  assert.equal(
    ((await cancelEvent(id)).metadata as any).refundBanner,
    "Request cancelled. Your $42 deposit and $3.15 processing fee were refunded to your card. It may take 5–10 business days to appear.",
  );
  assert.match(String(result.body.message), /^Request cancelled\. The borrower's \$42 refundable deposit was refunded to their card\.$/);
});

test("a cancel that moved no money to the card has no banner on the event", async () => {
  const owner = await newUser("owner");
  const borrower = await newUser("borrower");
  const { id } = await newRequest(owner, borrower, withHold());
  const result = await cancelBorrowRentRequest({ requestId: id, actorId: borrower }, deps(fakeStripe()), NOW);
  assert.equal(result.status, 200);
  assert.equal(((await cancelEvent(id)).metadata as any).refundBanner, undefined);
});
