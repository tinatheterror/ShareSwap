import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  db,
  itemRequests,
  items,
  messages,
  notifications,
  pool,
  rentalPayouts,
  shareCoinsTransactions,
  users,
} from "@workspace/db";
import {
  expireDueRequestsForUser,
  expireRequestIfDue,
  guardHandoffWindow,
  runRequestExpirySweep,
  type RequestExpiryDeps,
} from "./request-expiry-service.js";
import { buildExpirySweepOptions, resolveRemindersEnabled } from "./scheduled-job-options";

// The owner's handoff-code warning (handoff-owner-warning.test.ts) is a separate, default-on switch; these tests count notifications
// and pushes for the expiry and its reminders, so it is switched off here.
process.env.HANDOFF_OWNER_WARNING = "off";

// Oct 2–5 (the agreed dates) → cutoff Oct 4 23:59:59 in Vancouver (PDT, UTC-7)
// = 2026-10-05T06:59:59Z. Request dates never move; only the cutoff matters here.
const CUTOFF = new Date("2026-10-05T06:59:59.999Z");
const AT_CUTOFF = CUTOFF;
const ONE_SECOND_AFTER = new Date(CUTOFF.getTime() + 1_000);
const ONE_SECOND_BEFORE = new Date(CUTOFF.getTime() - 1_000);
const FIVE_HOURS_BEFORE = new Date(CUTOFF.getTime() - 5 * 3_600_000);
const THREE_HOURS_BEFORE = new Date(CUTOFF.getTime() - 3 * 3_600_000);

const UNIQUE = `request-expiry-${Date.now()}`;
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];
let ownerId: number;
let borrowerId: number;
let strangerId: number;

// ── Fake Stripe: records every call; capture is a hard failure ────────────────

function fakeStripe(options: { failCancel?: () => boolean; intents?: Record<string, { amount: number; metadata?: Record<string, string> }> } = {}) {
  const calls = {
    cancel: [] as { id: string; options?: { idempotencyKey?: string } }[],
    refunds: [] as { params: Record<string, unknown>; options?: { idempotencyKey?: string } }[],
    capture: [] as string[],
  };
  const intentStatus = new Map<string, string>();
  const deps: RequestExpiryDeps = {
    // The read path is live here; the read-policy tests below override it.
    readPolicy: async () => ({ mode: "live", maxCutoffAgeMs: null }),
    stripe: {
      paymentIntents: {
        retrieve: async (id: string) => ({ id, status: intentStatus.get(id) ?? "requires_capture", ...(options.intents?.[id] ?? {}) }),
        create: async () => {
          throw new Error("expiry must never create a payment");
        },
        cancel: async (id: string, _params?: unknown, opts?: { idempotencyKey?: string }) => {
          if (options.failCancel?.()) throw new Error("stripe unavailable");
          calls.cancel.push({ id, options: opts });
          intentStatus.set(id, "canceled");
          return { id, status: "canceled" };
        },
        capture: async (id: string) => {
          calls.capture.push(id);
          throw new Error("expiry must never capture");
        },
      },
      refunds: {
        create: async (params: Record<string, unknown>, opts?: { idempotencyKey?: string }) => {
          calls.refunds.push({ params, options: opts });
          return { id: `re_${calls.refunds.length}` };
        },
      },
    } as any,
  };
  return { calls, intentStatus, deps };
}

const noStripe = () => fakeStripe();

// ── Fixtures ──────────────────────────────────────────────────────────────────

async function newItem(overrides: Partial<typeof items.$inferInsert> = {}) {
  const [item] = await db
    .insert(items)
    .values({
      ownerId,
      name: `${UNIQUE}-item-${itemIds.length}`,
      description: "Request expiry test item",
      conditionRating: 4,
      photos: [],
      isLendable: true,
      isRentable: true,
      isSwappable: true,
      isGift: true,
      isAvailable: false, // an accepted request holds the item
      replacementValue: 100,
      securityDeposit: "10.00",
      lendingDuration: 7,
      shareCoinsReward: "0",
      shareCoinPrice: "7.00",
      ...overrides,
    })
    .returning({ id: items.id });
  itemIds.push(item.id);
  return item.id;
}

async function newRequest(overrides: Partial<typeof itemRequests.$inferInsert> = {}) {
  const itemId = overrides.itemId ?? (await newItem());
  const [request] = await db
    .insert(itemRequests)
    .values({
      itemId,
      requesterId: borrowerId,
      requestType: "BORROW",
      status: "ACCEPTED",
      startDate: new Date("2026-10-02T00:00:00.000Z"),
      endDate: new Date("2026-10-05T00:00:00.000Z"),
      shareCoinAmount: "3.00",
      handoffPin: "4321",
      pinExpiresAt: CUTOFF,
      depositMethod: "in_app",
      ...overrides,
    })
    .returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { id: request.id, itemId };
}

async function load(requestId: number) {
  const [request] = await db.select().from(itemRequests).where(eq(itemRequests.id, requestId));
  return request;
}

async function itemAvailable(itemId: number) {
  const [item] = await db.select({ isAvailable: items.isAvailable }).from(items).where(eq(items.id, itemId));
  return item.isAvailable;
}

async function chat(requestId: number) {
  return db.select().from(messages).where(eq(messages.requestId, requestId));
}

async function notes(requestId: number, type?: string) {
  const rows = await db.select().from(notifications).where(eq(notifications.requestId, requestId));
  return type ? rows.filter((n) => n.type === type) : rows;
}

async function coins(userId: number) {
  const [row] = await db.select({ shareCoins: users.shareCoins }).from(users).where(eq(users.id, userId));
  return Number(row.shareCoins);
}

before(async () => {
  const [owner, borrower, stranger] = await db
    .insert(users)
    .values([
      { username: `${UNIQUE}-owner`, password: "x", emailVerified: true, shareCoins: "5.00", pendingRentalBalance: "0.00" },
      { username: `${UNIQUE}-borrower`, password: "x", emailVerified: true, shareCoins: "50.00" },
      { username: `${UNIQUE}-stranger`, password: "x", emailVerified: true },
    ])
    .returning({ id: users.id });
  ownerId = owner.id;
  borrowerId = borrower.id;
  strangerId = stranger.id;
  userIds.push(owner.id, borrower.id, stranger.id);
});

after(async () => {
  if (requestIds.length) {
    await db.delete(rentalPayouts).where(inArray(rentalPayouts.requestId, requestIds));
    await db.delete(messages).where(inArray(messages.requestId, requestIds));
    await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
    await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
  }
  if (userIds.length) await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
  if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  await pool.end();
});

// ── Transition: ACCEPTED → EXPIRED ────────────────────────────────────────────

test("ACCEPTED expires one second after the cutoff, not at it", async () => {
  const { id, itemId } = await newRequest();
  const stripe = noStripe();

  assert.equal((await expireRequestIfDue(id, stripe.deps, ONE_SECOND_BEFORE)).status, "not_due");
  assert.equal((await expireRequestIfDue(id, stripe.deps, AT_CUTOFF)).status, "not_due");
  assert.equal((await load(id)).status, "ACCEPTED");
  assert.equal(await itemAvailable(itemId), false);

  const outcome = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal(outcome.status, "expired");

  const request = await load(id);
  assert.equal(request.status, "EXPIRED");
  assert.equal(request.expiredAt?.getTime(), ONE_SECOND_AFTER.getTime());
  assert.equal(request.handoffPin, null, "the handoff code dies with the request");
});

test("expiry never moves the agreed dates or touches ShareCoins", async () => {
  const { id } = await newRequest();
  const before = await load(id);
  const borrowerBefore = await coins(borrowerId);
  const ownerBefore = await coins(ownerId);

  await expireRequestIfDue(id, noStripe().deps, ONE_SECOND_AFTER);

  const after = await load(id);
  assert.equal(after.startDate?.toISOString(), before.startDate?.toISOString());
  assert.equal(after.endDate?.toISOString(), before.endDate?.toISOString());
  assert.equal(after.shareCoinAmount, before.shareCoinAmount);
  assert.equal(after.shareCoinsCharged, before.shareCoinsCharged);
  assert.equal(await coins(borrowerId), borrowerBefore);
  assert.equal(await coins(ownerId), ownerBefore);
});

test("the item frees up so other neighbours can request it", async () => {
  const { id, itemId } = await newRequest();
  const freed: number[] = [];
  const stripe = fakeStripe();
  await expireRequestIfDue(id, { ...stripe.deps, onItemFreed: (itemIdFreed) => void freed.push(itemIdFreed) }, ONE_SECOND_AFTER);
  assert.equal(await itemAvailable(itemId), true);
  assert.deepEqual(freed, [itemId]);
});

test("both people are told, with the cutoff and the money outcome", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED",
    depositPaymentIntentId: "pi_notify",
    depositStatus: "authorized",
    depositMode: "authorization",
    trustDepositAmount: "25.00",
  });
  const pushes: number[] = [];
  const stripe = fakeStripe();
  await expireRequestIfDue(id, { ...stripe.deps, push: (userId) => void pushes.push(userId) }, ONE_SECOND_AFTER);

  const expired = await notes(id, "request_expired");
  assert.deepEqual(expired.map((n) => n.userId).sort(), [ownerId, borrowerId].sort());
  const borrowerNote = expired.find((n) => n.userId === borrowerId)!;
  assert.match(borrowerNote.message, /expired — no handoff happened by Oct 4, 11:59 PM/);
  assert.match(borrowerNote.message, /deposit hold has been released/);
  const ownerNote = expired.find((n) => n.userId === ownerId)!;
  assert.match(ownerNote.message, /available again/);
  assert.deepEqual(pushes.sort(), [ownerId, borrowerId].sort());

  const texts = (await chat(id)).map((m) => m.content);
  assert.ok(texts.some((t) => /Request expired — no handoff happened by Oct 4, 11:59 PM/.test(t)));
  assert.ok(texts.some((t) => /Deposit hold released/.test(t)));
});

// ── Transition: DEPOSIT_CONFIRMED → EXPIRED (money released, never captured) ───

test("DEPOSIT_CONFIRMED cancels the hold with a deterministic key and never captures", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED",
    depositPaymentIntentId: "pi_hold_1",
    depositStatus: "authorized",
    depositMode: "authorization",
    trustDepositAmount: "25.00",
  });
  const stripe = fakeStripe();

  const outcome = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal(outcome.status, "expired");
  assert.deepEqual(stripe.calls.cancel, [
    { id: "pi_hold_1", options: { idempotencyKey: `expire-${id}-pi_hold_1` } },
  ]);
  assert.deepEqual(stripe.calls.capture, []);
  assert.deepEqual(stripe.calls.refunds, []);

  const request = await load(id);
  assert.equal(request.status, "EXPIRED");
  assert.equal(request.depositStatus, "released");
  assert.ok(request.depositReleasedAt);
  assert.equal(request.depositOperationToken, null, "the fence is cleared");
  assert.equal(request.depositRenewalStatus, null);
});

test("a previous hold awaiting cancellation is released too, each with its own key", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED",
    depositPaymentIntentId: "pi_new",
    depositPreviousPaymentIntentId: "pi_old",
    depositStatus: "authorized",
    depositMode: "authorization",
  });
  const stripe = fakeStripe();
  await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.deepEqual(
    stripe.calls.cancel.map((c) => [c.id, c.options?.idempotencyKey]),
    [
      ["pi_old", `expire-${id}-pi_old`],
      ["pi_new", `expire-${id}-pi_new`],
    ],
  );
  assert.equal((await load(id)).depositPreviousPaymentIntentId, null);
});

test("a refundable-charge deposit is refunded in full (the processing fee included: nobody can tell who did not show), never captured or cancelled", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED",
    depositPaymentIntentId: "pi_refundable",
    depositStatus: "authorized",
    depositMode: "refundable_charge",
    trustDepositAmount: "40.00",
  });
  // 40 deposit + 3 processing fee charged.
  const stripe = fakeStripe({ intents: { pi_refundable: { amount: 4300, metadata: { depositAmount: "40" } } } });
  stripe.intentStatus.set("pi_refundable", "succeeded");

  const outcome = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal(outcome.status, "expired");
  assert.deepEqual(stripe.calls.capture, []);
  assert.deepEqual(stripe.calls.cancel, []);
  assert.deepEqual(stripe.calls.refunds.map((r) => r.params), [{ payment_intent: "pi_refundable" }], "no amount: the whole payment, fee included");
  assert.match((await chat(id)).map((m) => m.content).join("\n"), /Deposit and processing fee refunded\. It may take 5–10 business days/);
});

test("a refundable charge that carried no fee says only 'Deposit refunded.' when it expires", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED",
    depositPaymentIntentId: "pi_refundable",
    depositStatus: "authorized",
    depositMode: "refundable_charge",
    trustDepositAmount: "40.00",
  });
  const stripe = fakeStripe({ intents: { pi_refundable: { amount: 4000, metadata: { depositAmount: "40" } } } });
  stripe.intentStatus.set("pi_refundable", "succeeded");

  await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  const text = (await chat(id)).map((m) => m.content).join("\n");
  assert.match(text, /Deposit refunded\. It may take 5–10 business days/);
  assert.doesNotMatch(text, /processing fee refunded/);
});

test("an in-person deposit has nothing to release and makes no Stripe call", async () => {
  const { id } = await newRequest({ status: "DEPOSIT_CONFIRMED", depositMethod: "in_person" });
  const stripe = fakeStripe();
  await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal((await load(id)).status, "EXPIRED");
  assert.deepEqual(stripe.calls, { cancel: [], refunds: [], capture: [] });
  assert.equal((await load(id)).depositStatus, null);
});

test("a rental fee charged up front is refunded in full and the held payout is voided", async () => {
  await db.update(users).set({ pendingRentalBalance: "9.50" }).where(eq(users.id, ownerId));
  const { id } = await newRequest({
    requestType: "RENT",
    status: "DEPOSIT_CONFIRMED",
    depositPaymentIntentId: "pi_rent_hold",
    depositStatus: "authorized",
    depositMode: "authorization",
    trustDepositAmount: "30.00",
    rentalAmount: "10.00",
  });
  await db.insert(rentalPayouts).values({
    userId: ownerId,
    requestId: id,
    amount: "10.00",
    rentalAmount: "10.00",
    netAmount: "9.50",
    status: "held",
    stripePaymentIntentId: "pi_rent_fee",
  });
  const stripe = fakeStripe();

  const outcome = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal(outcome.status, "expired");

  // The fee is its own PaymentIntent: refunded whole (no amount = full), keyed per request + intent.
  assert.deepEqual(stripe.calls.refunds, [
    { params: { payment_intent: "pi_rent_fee" }, options: { idempotencyKey: `expire-refund-${id}-pi_rent_fee` } },
  ]);
  assert.deepEqual(stripe.calls.cancel.map((c) => c.id), ["pi_rent_hold"]);
  assert.deepEqual(stripe.calls.capture, []);

  const [payout] = await db.select().from(rentalPayouts).where(eq(rentalPayouts.requestId, id));
  assert.equal(payout.status, "cancelled");
  const [owner] = await db.select({ pending: users.pendingRentalBalance }).from(users).where(eq(users.id, ownerId));
  assert.equal(Number(owner.pending), 0);

  const borrowerNote = (await notes(id, "request_expired")).find((n) => n.userId === borrowerId)!;
  assert.match(borrowerNote.message, /rental fee has been refunded in full/);
});

test("a RENT whose deposit was charged is one payment of deposit + rental + fee: expiry refunds the whole payment, the fee included, and voids the payout", async () => {
  await db.update(users).set({ pendingRentalBalance: "9.50" }).where(eq(users.id, ownerId));
  const { id } = await newRequest({
    requestType: "RENT",
    status: "DEPOSIT_CONFIRMED",
    depositPaymentIntentId: "pi_combined",
    depositStatus: "authorized",
    depositMode: "refundable_charge",
    trustDepositAmount: "30.00",
    rentalAmount: "10.00",
    rentalProcessingFee: "1.50",
  });
  await db.insert(rentalPayouts).values({
    userId: ownerId, requestId: id, amount: "10.00", rentalAmount: "10.00", netAmount: "9.50", status: "held", stripePaymentIntentId: "pi_combined",
  });
  const stripe = fakeStripe({ intents: { pi_combined: { amount: 4150, metadata: { type: "refundable_security_deposit", depositAmount: "30", rentalAmount: "10", rentalAmountCharged: "10", processingFee: "1.5" } } } });
  stripe.intentStatus.set("pi_combined", "succeeded");

  const outcome = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal(outcome.status, "expired");

  // One payment, one refund of all of it (no amount): the payout's payment is the deposit's payment, so it is not refunded a second time.
  assert.deepEqual(stripe.calls.refunds.map((r) => r.params), [{ payment_intent: "pi_combined" }]);
  assert.deepEqual(stripe.calls.cancel, []);
  assert.deepEqual(stripe.calls.capture, []);
  const [payout] = await db.select().from(rentalPayouts).where(eq(rentalPayouts.requestId, id));
  assert.equal(payout.status, "cancelled");
  const [owner] = await db.select({ pending: users.pendingRentalBalance }).from(users).where(eq(users.id, ownerId));
  assert.equal(Number(owner.pending), 0);
  // The renter is told everything came back, the rental fee first.
  const stamp = (await chat(id)).find((m) => (m.content ?? "").startsWith("✅") && /refunded/.test(m.content ?? ""));
  assert.equal(stamp?.content, "✅ Rental fee, deposit and processing fee refunded. It may take 5–10 business days to show on your card.");
});

test("a rental fee that is already refunded counts as done", async () => {
  const { id } = await newRequest({ requestType: "RENT", status: "DEPOSIT_CONFIRMED", depositMethod: "in_person" });
  await db.insert(rentalPayouts).values({
    userId: ownerId, requestId: id, amount: "10.00", rentalAmount: "10.00", netAmount: "9.50",
    status: "held", stripePaymentIntentId: "pi_already_refunded",
  });
  const stripe = fakeStripe();
  (stripe.deps.stripe as any).refunds.create = async () => {
    throw Object.assign(new Error("already refunded"), { code: "charge_already_refunded" });
  };
  assert.equal((await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER)).status, "expired");
});

// ── What must NOT expire ──────────────────────────────────────────────────────

test("AWAITING_HANDOFF_CONFIRM is never expired: someone already confirmed", async () => {
  const { id, itemId } = await newRequest({
    status: "AWAITING_HANDOFF_CONFIRM",
    ownerConfirmedHandoff: true,
    handoffConfirmDeadline: new Date(CUTOFF.getTime() + 86_400_000),
  });
  const stripe = fakeStripe();
  const outcome = await expireRequestIfDue(id, stripe.deps, new Date(CUTOFF.getTime() + 3_600_000));
  assert.equal(outcome.status, "not_applicable");
  assert.equal((await load(id)).status, "AWAITING_HANDOFF_CONFIRM");
  assert.equal(await itemAvailable(itemId), false);
  assert.deepEqual(stripe.calls, { cancel: [], refunds: [], capture: [] });
});

test("other statuses and request types are left alone", async () => {
  const stripe = fakeStripe();
  for (const overrides of [
    { status: "PENDING" },
    { status: "IN_PROGRESS" },
    { status: "COMPLETED" },
    { status: "CANCELLED" },
    { status: "HANDOFF_DISPUTED" },
    { status: "ACCEPTED", requestType: "GIFT" },
    { status: "ACCEPTED", requestType: "SWAP" },
  ]) {
    const { id } = await newRequest(overrides);
    const outcome = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
    assert.equal(outcome.status, "not_applicable", JSON.stringify(overrides));
    assert.equal((await load(id)).status, overrides.status);
  }
  assert.deepEqual(stripe.calls, { cancel: [], refunds: [], capture: [] });
});

test("a request without usable dates never expires on a schedule", async () => {
  const { id } = await newRequest({ startDate: null, endDate: null });
  assert.equal((await expireRequestIfDue(id, noStripe().deps, ONE_SECOND_AFTER)).status, "not_applicable");
  assert.equal((await load(id)).status, "ACCEPTED");
});

test("agreed counter-dates decide the cutoff, not the original dates", async () => {
  const { id } = await newRequest({
    counterStartDate: new Date("2026-10-02T00:00:00.000Z"),
    counterEndDate: new Date("2026-10-09T00:00:00.000Z"),
  });
  assert.equal((await expireRequestIfDue(id, noStripe().deps, ONE_SECOND_AFTER)).status, "not_due");
  assert.equal((await load(id)).status, "ACCEPTED");
});

test("a one-day request's cutoff is the end of its start day, never before it starts", async () => {
  // Oct 2 → Oct 3: end − 24h lands inside the start day, so the cutoff is Oct 2 23:59:59 PDT.
  const { id } = await newRequest({
    startDate: new Date("2026-10-02T00:00:00.000Z"),
    endDate: new Date("2026-10-03T00:00:00.000Z"),
  });
  const stripe = noStripe();
  const lastSecondOfStartDay = new Date("2026-10-03T06:59:59.999Z");
  assert.equal((await expireRequestIfDue(id, stripe.deps, lastSecondOfStartDay)).status, "not_due");
  assert.equal((await expireRequestIfDue(id, stripe.deps, new Date("2026-10-03T07:00:00.000Z"))).status, "expired");
});

// ── Idempotence, failure, retry ───────────────────────────────────────────────

test("expiring twice is harmless: one set of messages, notifications and Stripe calls", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_twice", depositStatus: "authorized", depositMode: "authorization",
  });
  const stripe = fakeStripe();
  const first = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  const second = await expireRequestIfDue(id, stripe.deps, new Date(ONE_SECOND_AFTER.getTime() + 60_000));
  assert.equal(first.status, "expired");
  assert.equal(second.status, "not_applicable");
  assert.equal(stripe.calls.cancel.length, 1);
  assert.equal((await notes(id, "request_expired")).length, 2);
  assert.equal((await chat(id)).filter((m) => /Request expired/.test(m.content)).length, 1);
  assert.equal((await load(id)).expiredAt?.getTime(), ONE_SECOND_AFTER.getTime());
});

test("a Stripe failure leaves the request open and retryable, and the retry reuses the same key", async () => {
  const { id, itemId } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_flaky", depositStatus: "authorized", depositMode: "authorization",
  });
  let failing = true;
  const stripe = fakeStripe({ failCancel: () => failing });

  const failed = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal(failed.status, "failed");
  let request = await load(id);
  assert.equal(request.status, "DEPOSIT_CONFIRMED", "not expired while the hold is still on the card");
  assert.equal(request.depositOperationToken, null, "the fence is released so a retry can claim it");
  assert.equal(request.depositRenewalStatus, null, "the operation marker is restored, not left as terminal_action");
  assert.equal(await itemAvailable(itemId), false);
  assert.equal((await notes(id, "request_expired")).length, 0);

  failing = false;
  const retried = await expireRequestIfDue(id, stripe.deps, new Date(ONE_SECOND_AFTER.getTime() + 60_000));
  assert.equal(retried.status, "expired");
  assert.deepEqual(stripe.calls.cancel, [{ id: "pi_flaky", options: { idempotencyKey: `expire-${id}-pi_flaky` } }]);
  assert.equal((await load(id)).status, "EXPIRED");
});

test("a failed expiry is logged, and an intent Stripe does not know (like pi_test_1) leaves the request unexpired", async () => {
  const { id, itemId } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_test_1", depositStatus: "authorized", depositMode: "authorization",
  });
  const stripe = fakeStripe();
  (stripe.deps.stripe as any).paymentIntents.retrieve = async (intentId: string) => {
    throw Object.assign(new Error(`No such payment_intent: '${intentId}'`), { code: "resource_missing" });
  };

  const logged: string[] = [];
  const realError = console.error;
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); };
  let outcome;
  try {
    outcome = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  } finally {
    console.error = realError;
  }

  assert.equal(outcome.status, "failed");
  assert.equal(logged.length, 1);
  assert.match(logged[0], new RegExp(`request ${id}`));
  assert.match(logged[0], /pi_test_1/);
  assert.match(logged[0], /No such payment_intent/);
  const request = await load(id);
  assert.equal(request.status, "DEPOSIT_CONFIRMED");
  assert.equal(request.expiredAt, null);
  assert.equal(request.depositStatus, "authorized", "we do not claim a release that never happened");
  assert.equal(request.depositOperationToken, null);
  assert.equal(await itemAvailable(itemId), false);
  assert.equal((await notes(id, "request_expired")).length, 0);
  assert.deepEqual(stripe.calls, { cancel: [], refunds: [], capture: [] });
});

test("silent expiry releases the hold and frees the item but notifies nobody and dates everything at the cutoff", async () => {
  const { id, itemId } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_silent", depositStatus: "authorized", depositMode: "authorization",
  });
  const stripe = fakeStripe();
  const pushed: number[] = [];
  const freed: number[] = [];
  const deps = { ...stripe.deps, push: (userId: number) => { pushed.push(userId); }, onItemFreed: (i: number) => { freed.push(i); } };

  const outcome = await expireRequestIfDue(id, deps, ONE_SECOND_AFTER, { silent: true });
  assert.equal(outcome.status, "expired");
  assert.deepEqual(stripe.calls.cancel.map((c) => c.id), ["pi_silent"]);
  const request = await load(id);
  assert.equal(request.status, "EXPIRED");
  assert.equal(request.depositStatus, "released");
  assert.equal(request.expiredAt?.getTime(), (outcome as { cutoff: Date }).cutoff.getTime());
  assert.equal(await itemAvailable(itemId), true);
  assert.equal((await notes(id)).length, 0);
  assert.deepEqual(pushed, []);
  assert.deepEqual(freed, []);
  const messagesForRequest = await chat(id);
  assert.ok(messagesForRequest.length > 0);
  assert.ok(messagesForRequest.every((m) => m.isRead && m.createdAt?.getTime() === request.expiredAt?.getTime()));
});

test("a rental refund failure also leaves the request open and retryable", async () => {
  const { id } = await newRequest({ requestType: "RENT", status: "DEPOSIT_CONFIRMED", depositMethod: "in_person" });
  await db.insert(rentalPayouts).values({
    userId: ownerId, requestId: id, amount: "10.00", rentalAmount: "10.00", netAmount: "9.50",
    status: "held", stripePaymentIntentId: "pi_fee_flaky",
  });
  const stripe = fakeStripe();
  const realRefund = (stripe.deps.stripe as any).refunds.create;
  (stripe.deps.stripe as any).refunds.create = async () => { throw new Error("stripe unavailable"); };
  assert.equal((await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER)).status, "failed");
  assert.equal((await load(id)).status, "DEPOSIT_CONFIRMED");
  const [payout] = await db.select().from(rentalPayouts).where(eq(rentalPayouts.requestId, id));
  assert.equal(payout.status, "held", "the payout is only voided once the refund went through");

  (stripe.deps.stripe as any).refunds.create = realRefund;
  assert.equal((await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER)).status, "expired");
});

test("a deposit operation already in flight makes expiry back off", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_busy", depositStatus: "authorized",
    depositRenewalStatus: "terminal_action", depositOperationToken: "someone-else", depositOperationType: "capture",
    depositRenewalAttemptedAt: new Date(),
  });
  const stripe = fakeStripe();
  const outcome = await expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal(outcome.status, "busy");
  assert.equal((await load(id)).status, "DEPOSIT_CONFIRMED");
  assert.deepEqual(stripe.calls, { cancel: [], refunds: [], capture: [] });
});

// ── The deadline race ─────────────────────────────────────────────────────────

/** The conditional update every handoff route now uses to move a request on. */
async function handoffUpdate(requestId: number, fromStatus: string) {
  return db
    .update(itemRequests)
    .set({ status: "AWAITING_HANDOFF_CONFIRM", ownerConfirmedHandoff: true })
    .where(and(eq(itemRequests.id, requestId), eq(itemRequests.status, fromStatus), isNull(itemRequests.depositOperationToken)))
    .returning({ id: itemRequests.id });
}

test("race: a handoff that commits just before the claim wins, and nothing is released", async () => {
  // The 11:59:58 handoff has taken the row lock; the expiry (already past the cutoff
  // by its own clock) queues behind it and must re-check under the lock.
  const { id, itemId } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_race_a", depositStatus: "authorized", depositMode: "authorization",
  });
  const stripe = fakeStripe();
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT 1 FROM item_requests WHERE id = $1 FOR UPDATE", [id]);
    const expiry = expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
    await new Promise((resolve) => setTimeout(resolve, 400)); // expiry is now blocked on the lock
    await holder.query("UPDATE item_requests SET status = 'AWAITING_HANDOFF_CONFIRM', owner_confirmed_handoff = true WHERE id = $1", [id]);
    await holder.query("COMMIT");

    const outcome = await expiry;
    assert.equal(outcome.status, "not_applicable");
  } finally {
    holder.release();
  }
  const request = await load(id);
  assert.equal(request.status, "AWAITING_HANDOFF_CONFIRM");
  assert.equal(request.depositOperationToken, null, "the claim was handed back");
  assert.equal(request.depositRenewalStatus, null);
  assert.equal(await itemAvailable(itemId), false);
  assert.deepEqual(stripe.calls, { cancel: [], refunds: [], capture: [] }, "no hold released for a handed-off item");
  assert.equal((await notes(id, "request_expired")).length, 0);
});

test("race: once the expiry holds the claim, a handoff update matches no row", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_race_b", depositStatus: "authorized", depositMode: "authorization",
  });
  // Expiry mid-flight: Stripe is slow, so the claim is held while a handoff arrives.
  let releaseStripe!: () => void;
  const stripeGate = new Promise<void>((resolve) => { releaseStripe = resolve; });
  const stripe = fakeStripe();
  const realCancel = (stripe.deps.stripe as any).paymentIntents.cancel;
  (stripe.deps.stripe as any).paymentIntents.cancel = async (...args: unknown[]) => {
    await stripeGate;
    return realCancel(...args);
  };

  const expiry = expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const lateHandoff = await handoffUpdate(id, "DEPOSIT_CONFIRMED");
  assert.equal(lateHandoff.length, 0, "the handoff is refused while the expiry owns the request");
  releaseStripe();

  assert.equal((await expiry).status, "expired");
  assert.equal((await load(id)).status, "EXPIRED");
});

test("race: after the expiry commits, a handoff update matches no row", async () => {
  const { id } = await newRequest();
  await expireRequestIfDue(id, noStripe().deps, ONE_SECOND_AFTER);
  assert.equal((await handoffUpdate(id, "ACCEPTED")).length, 0);
  assert.equal((await load(id)).status, "EXPIRED");
});

test("race: expiry and handoff fired together produce exactly one winner and a consistent request", async () => {
  const outcomes = { expired: 0, handedOff: 0 };
  for (let round = 0; round < 15; round++) {
    const { id, itemId } = await newRequest({
      status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: `pi_race_c_${round}`, depositStatus: "authorized", depositMode: "authorization",
    });
    const stripe = fakeStripe();
    const [expiry, handoff] = await Promise.all([
      expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER),
      handoffUpdate(id, "DEPOSIT_CONFIRMED"),
    ]);

    const request = await load(id);
    const handedOff = handoff.length === 1;
    if (handedOff) {
      outcomes.handedOff++;
      assert.notEqual(expiry.status, "expired", `round ${round}: both won`);
      assert.equal(request.status, "AWAITING_HANDOFF_CONFIRM");
      assert.deepEqual(stripe.calls.cancel, [], `round ${round}: hold released for a handed-off item`);
      assert.equal(await itemAvailable(itemId), false);
    } else {
      outcomes.expired++;
      assert.equal(expiry.status, "expired", `round ${round}: neither won`);
      assert.equal(request.status, "EXPIRED");
      assert.equal(stripe.calls.cancel.length, 1);
      assert.equal(await itemAvailable(itemId), true);
    }
    assert.deepEqual(stripe.calls.capture, []);
    assert.equal(request.depositOperationToken, null);
  }
  assert.equal(outcomes.expired + outcomes.handedOff, 15);
});

test("race: two expiries at once act once", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_double", depositStatus: "authorized", depositMode: "authorization",
  });
  const stripe = fakeStripe();
  const results = await Promise.all([
    expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER),
    expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER),
    expireRequestIfDue(id, stripe.deps, ONE_SECOND_AFTER),
  ]);
  assert.equal(results.filter((r) => r.status === "expired").length, 1);
  assert.equal(stripe.calls.cancel.length, 1);
  assert.equal((await notes(id, "request_expired")).length, 2);
  assert.equal((await load(id)).status, "EXPIRED");
});

// ── Guard used by the handoff, code-redemption and payment routes ─────────────

test("guard: a dead code gets the clear expiry message, not a generic one", async () => {
  const { id } = await newRequest();
  await expireRequestIfDue(id, noStripe().deps, ONE_SECOND_AFTER);
  const guard = await guardHandoffWindow(id, noStripe().deps, new Date(CUTOFF.getTime() + 86_400_000));
  assert.equal(guard.blocked, true);
  if (guard.blocked) {
    assert.equal(guard.code, "REQUEST_EXPIRED");
    assert.equal(guard.error, "This request expired Oct 4 at 11:59 PM.");
    assert.equal(guard.expired, true);
    assert.equal(guard.cutoff?.toISOString(), CUTOFF.toISOString());
  }
});

test("guard: lets a handoff through right up to the cutoff", async () => {
  const { id } = await newRequest();
  assert.deepEqual(await guardHandoffWindow(id, noStripe().deps, ONE_SECOND_BEFORE), { blocked: false });
  assert.deepEqual(await guardHandoffWindow(id, noStripe().deps, AT_CUTOFF), { blocked: false });
  assert.equal((await load(id)).status, "ACCEPTED");
});

test("guard: expires a due request on the spot, so a stale status is never acted on", async () => {
  const { id } = await newRequest();
  const guard = await guardHandoffWindow(id, noStripe().deps, ONE_SECOND_AFTER);
  assert.equal(guard.blocked, true);
  assert.equal((await load(id)).status, "EXPIRED");
});

test("guard: still blocks past the cutoff when the expiry itself fails (Stripe down)", async () => {
  const { id } = await newRequest({
    status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_guard", depositStatus: "authorized", depositMode: "authorization",
  });
  const stripe = fakeStripe({ failCancel: () => true });
  const guard = await guardHandoffWindow(id, stripe.deps, ONE_SECOND_AFTER);
  assert.equal(guard.blocked, true);
  if (guard.blocked) assert.equal(guard.expired, false);
  assert.equal((await load(id)).status, "DEPOSIT_CONFIRMED");
});

test("guard: an already-confirmed handoff may still finish after the cutoff", async () => {
  const { id } = await newRequest({ status: "AWAITING_HANDOFF_CONFIRM", ownerConfirmedHandoff: true });
  assert.deepEqual(await guardHandoffWindow(id, noStripe().deps, new Date(CUTOFF.getTime() + 3_600_000)), { blocked: false });
});

// ── Read-time check ───────────────────────────────────────────────────────────

test("reading a user's requests expires only the due ones that involve them", async () => {
  const mine = await newRequest();
  const notDue = await newRequest({ endDate: new Date("2026-10-20T00:00:00.000Z") });
  const strangers = await newRequest({ requesterId: strangerId });
  const stripe = noStripe();

  const count = await expireDueRequestsForUser(borrowerId, stripe.deps, ONE_SECOND_AFTER);
  assert.ok(count >= 1);
  assert.equal((await load(mine.id)).status, "EXPIRED");
  assert.equal((await load(notDue.id)).status, "ACCEPTED");
  assert.equal((await load(strangers.id)).status, "ACCEPTED", "another borrower's request is not touched by this read");
});

// ── Read-path switch (request-expiry-on-read): live / dry-run / off ───────────

const DAY_MS = 86_400_000;

/** Earlier tests leave due requests behind; a read expires at most 10 per call, so park them first. */
async function parkOtherRequests(keep: number[]) {
  const others = requestIds.filter((id) => !keep.includes(id));
  if (others.length) {
    await db
      .update(itemRequests)
      .set({ status: "CANCELLED" })
      .where(and(inArray(itemRequests.id, others), inArray(itemRequests.status, ["ACCEPTED", "DEPOSIT_CONFIRMED"])));
  }
}
const policy = (mode: "live" | "dry-run" | "off", maxCutoffAgeMs: number | null = null) => async () => ({ mode, maxCutoffAgeMs });

for (const mode of ["live", "dry-run", "off"] as const) {
  test(`guard (${mode}): still refuses a handoff after the cutoff`, async () => {
    const { id } = await newRequest();
    const stripe = noStripe();
    const guard = await guardHandoffWindow(id, { ...stripe.deps, readPolicy: policy(mode), log: () => {} }, ONE_SECOND_AFTER);
    assert.equal(guard.blocked, true);
    if (guard.blocked) {
      assert.equal(guard.code, "REQUEST_EXPIRED");
      assert.equal(guard.expired, mode === "live");
    }
    assert.equal((await load(id)).status, mode === "live" ? "EXPIRED" : "ACCEPTED");
  });
}

test("guard: a missing, throwing or failing policy is off: blocked, nothing expired", async () => {
  const stripe = noStripe();
  const none = await newRequest();
  const noPolicy = { ...stripe.deps, readPolicy: undefined };
  const g1 = await guardHandoffWindow(none.id, noPolicy, ONE_SECOND_AFTER);
  assert.equal(g1.blocked, true);

  const throwing = await newRequest();
  const g2 = await guardHandoffWindow(throwing.id, { ...stripe.deps, readPolicy: async () => { throw new Error("job_switches unreadable"); } }, ONE_SECOND_AFTER);
  assert.equal(g2.blocked, true);
  if (g1.blocked && g2.blocked) assert.deepEqual([g1.expired, g2.expired], [false, false]);
  assert.equal((await load(none.id)).status, "ACCEPTED");
  assert.equal((await load(throwing.id)).status, "ACCEPTED");
  assert.equal(stripe.calls.cancel.length, 0);
});

test("guard (dry-run): only logs, once per request, and touches nothing", async () => {
  const { id } = await newRequest({ status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_dry", depositStatus: "authorized", depositMode: "authorization" });
  const stripe = noStripe();
  const lines: string[] = [];
  const deps = { ...stripe.deps, readPolicy: policy("dry-run"), log: (l: string) => void lines.push(l) };
  await guardHandoffWindow(id, deps, ONE_SECOND_AFTER);
  await guardHandoffWindow(id, deps, ONE_SECOND_AFTER);
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`DRY-RUN \\(on read\\) would expire request ${id} `));
  const row = await load(id);
  assert.equal(row.status, "DEPOSIT_CONFIRMED");
  assert.equal(row.expiredAt, null);
  assert.deepEqual(stripe.calls.cancel, []);
  assert.deepEqual(stripe.calls.refunds, []);
});

test("guard (live) with a max cutoff age: older requests are still blocked but left for the silent cleanup", async () => {
  const old = await newRequest();
  const recent = await newRequest();
  const stripe = noStripe();
  const deps = { ...stripe.deps, readPolicy: policy("live", 3 * DAY_MS) };

  const tooOld = await guardHandoffWindow(old.id, deps, new Date(CUTOFF.getTime() + 4 * DAY_MS));
  assert.equal(tooOld.blocked, true);
  if (tooOld.blocked) assert.equal(tooOld.expired, false);
  assert.equal((await load(old.id)).status, "ACCEPTED");

  const inside = await guardHandoffWindow(recent.id, deps, new Date(CUTOFF.getTime() + 2 * DAY_MS));
  assert.equal(inside.blocked, true);
  assert.equal((await load(recent.id)).status, "EXPIRED");
});

test("guard: reports each read-path check, except when off", async () => {
  const seen: unknown[] = [];
  const stripe = noStripe();
  const a = await newRequest();
  const b = await newRequest();
  const c = await newRequest();
  const base = { ...stripe.deps, log: () => {}, onReadCheck: (s: unknown) => void seen.push(s) };
  await guardHandoffWindow(a.id, { ...base, readPolicy: policy("live") }, ONE_SECOND_AFTER);
  await guardHandoffWindow(b.id, { ...base, readPolicy: policy("dry-run") }, ONE_SECOND_AFTER);
  await guardHandoffWindow(c.id, { ...base, readPolicy: policy("off") }, ONE_SECOND_AFTER);
  assert.deepEqual(seen, [
    { mode: "live", expired: 1, wouldExpire: 0 },
    { mode: "dry-run", expired: 0, wouldExpire: 1 },
  ]);
});

test("reading a user's requests: off does nothing, even with no policy at all", async () => {
  const mine = await newRequest();
  const stripe = noStripe();
  assert.equal(await expireDueRequestsForUser(borrowerId, { ...stripe.deps, readPolicy: policy("off") }, ONE_SECOND_AFTER), 0);
  assert.equal(await expireDueRequestsForUser(borrowerId, { ...stripe.deps, readPolicy: undefined }, ONE_SECOND_AFTER), 0);
  assert.equal(await expireDueRequestsForUser(borrowerId, { ...stripe.deps, readPolicy: async () => { throw new Error("down"); } }, ONE_SECOND_AFTER), 0);
  assert.equal((await load(mine.id)).status, "ACCEPTED");
});

test("reading a user's requests: dry-run only logs the due ones", async () => {
  const mine = await newRequest();
  const notDue = await newRequest({ endDate: new Date("2026-10-20T00:00:00.000Z") });
  await parkOtherRequests([mine.id, notDue.id]);
  const stripe = noStripe();
  const lines: string[] = [];
  const count = await expireDueRequestsForUser(
    borrowerId,
    { ...stripe.deps, readPolicy: policy("dry-run"), log: (l) => void lines.push(l) },
    ONE_SECOND_AFTER,
  );
  assert.equal(count, 0);
  assert.ok(lines.some((l) => l.includes(`request ${mine.id} `)));
  assert.ok(!lines.some((l) => l.includes(`request ${notDue.id} `)));
  assert.equal((await load(mine.id)).status, "ACCEPTED");
  assert.equal(stripe.calls.cancel.length + stripe.calls.refunds.length, 0);
});

test("reading a user's requests (live) honours the max cutoff age", async () => {
  const old = await newRequest();
  await parkOtherRequests([old.id]);
  const stripe = noStripe();
  const later = new Date(CUTOFF.getTime() + 10 * DAY_MS);
  await expireDueRequestsForUser(borrowerId, { ...stripe.deps, readPolicy: policy("live", 3 * DAY_MS) }, later);
  assert.equal((await load(old.id)).status, "ACCEPTED", "past the max age: left for the silent cleanup");
  await expireDueRequestsForUser(borrowerId, { ...stripe.deps, readPolicy: policy("live", 30 * DAY_MS) }, later);
  assert.equal((await load(old.id)).status, "EXPIRED");
});

// ── Sweep: expiry, reminder, dry run (nothing here schedules itself) ──────────

test("sweep: reminds both people once, a few hours before the cutoff", async () => {
  const { id } = await newRequest({ status: "DEPOSIT_CONFIRMED", depositMethod: "in_person" });
  const pushes: number[] = [];
  const deps = { ...noStripe().deps, push: (userId: number) => void pushes.push(userId) };

  const tooEarly = await runRequestExpirySweep(deps, { now: FIVE_HOURS_BEFORE, onlyRequestIds: [id] });
  assert.equal(tooEarly.remindedCount, 0);
  assert.equal((await notes(id, "handoff_deadline_reminder")).length, 0);

  const first = await runRequestExpirySweep(deps, { now: THREE_HOURS_BEFORE, onlyRequestIds: [id] });
  assert.equal(first.remindedCount, 1);
  const reminders = await notes(id, "handoff_deadline_reminder");
  assert.deepEqual(reminders.map((n) => n.userId).sort(), [ownerId, borrowerId].sort());
  assert.equal(reminders[0].message, "Enter Pickup PIN by Oct 4, 11:59 PM or it expires.");
  assert.match(reminders[0].title, /^Hand off soon: /);
  assert.deepEqual(pushes.sort(), [ownerId, borrowerId].sort());
  assert.equal((await load(id)).status, "DEPOSIT_CONFIRMED", "a reminder changes nothing else");

  const second = await runRequestExpirySweep(deps, { now: new Date(THREE_HOURS_BEFORE.getTime() + 3_600_000), onlyRequestIds: [id] });
  assert.equal(second.remindedCount, 0);
  assert.equal((await notes(id, "handoff_deadline_reminder")).length, 2, "at most once");
});

test("sweep: the 4h reminder is claimed by expiry_reminder_sent_at, so repeated sweeps send exactly one", async () => {
  const { id } = await newRequest({ status: "DEPOSIT_CONFIRMED", depositMethod: "in_person" });
  const pushes: number[] = [];
  const deps = { ...noStripe().deps, push: (userId: number) => void pushes.push(userId) };
  // The options the in-process timer uses: reminders on, expiry a dry run.
  const timerOptions = (now: Date) => ({ ...buildExpirySweepOptions("dry-run", true, now), onlyRequestIds: [id] });

  assert.equal((await load(id)).expiryReminderSentAt, null);

  const first = await runRequestExpirySweep(deps, timerOptions(THREE_HOURS_BEFORE));
  assert.equal(first.remindedCount, 1);
  assert.deepEqual(first.candidates.map((c) => c.action), ["remind"]);
  assert.equal((await load(id)).expiryReminderSentAt?.getTime(), THREE_HOURS_BEFORE.getTime());

  // Same instant again, then a minute and an hour later: still one reminder.
  for (const now of [THREE_HOURS_BEFORE, new Date(THREE_HOURS_BEFORE.getTime() + 60_000), new Date(THREE_HOURS_BEFORE.getTime() + 3_600_000)]) {
    const again = await runRequestExpirySweep(deps, timerOptions(now));
    assert.equal(again.remindedCount, 0);
    assert.deepEqual(again.candidates, [], "a request already reminded is not even reported");
  }

  const reminders = await notes(id, "handoff_deadline_reminder");
  assert.equal(reminders.length, 2, "one for the owner, one for the borrower, and no more");
  assert.deepEqual(reminders.map((n) => n.userId).sort(), [ownerId, borrowerId].sort());
  assert.deepEqual(pushes.sort(), [ownerId, borrowerId].sort(), "one push each");
  assert.equal((await load(id)).expiryReminderSentAt?.getTime(), THREE_HOURS_BEFORE.getTime(), "the claim is never re-stamped");
  assert.equal((await load(id)).status, "DEPOSIT_CONFIRMED", "reminders never expire anything");
});

test("sweep: concurrent reminder runs send one reminder", async () => {
  const { id } = await newRequest({ depositMethod: "in_person" });
  const deps = noStripe().deps;
  const results = await Promise.all([
    runRequestExpirySweep(deps, { now: THREE_HOURS_BEFORE, onlyRequestIds: [id] }),
    runRequestExpirySweep(deps, { now: THREE_HOURS_BEFORE, onlyRequestIds: [id] }),
  ]);
  assert.equal(results.reduce((sum, r) => sum + r.remindedCount, 0), 1);
  assert.equal((await notes(id, "handoff_deadline_reminder")).length, 2);
});

test("sweep: nobody is reminded once a handoff was confirmed, or after the request expired", async () => {
  const awaiting = await newRequest({ status: "AWAITING_HANDOFF_CONFIRM", ownerConfirmedHandoff: true });
  const sweep = await runRequestExpirySweep(noStripe().deps, { now: THREE_HOURS_BEFORE, onlyRequestIds: [awaiting.id] });
  assert.equal(sweep.remindedCount, 0);
  assert.equal((await notes(awaiting.id)).length, 0);

  const due = await newRequest({ depositMethod: "in_person" });
  const expired = await runRequestExpirySweep(noStripe().deps, { now: ONE_SECOND_AFTER, onlyRequestIds: [due.id] });
  assert.equal(expired.expiredCount, 1);
  assert.equal((await notes(due.id, "handoff_deadline_reminder")).length, 0, "no reminder for a request that just expired");
});

test("sweep: expires what is due and leaves the rest", async () => {
  const dueRequest = await newRequest({ depositMethod: "in_person" });
  const later = await newRequest({ endDate: new Date("2026-10-20T00:00:00.000Z"), depositMethod: "in_person" });
  const result = await runRequestExpirySweep(noStripe().deps, { now: ONE_SECOND_AFTER, onlyRequestIds: [dueRequest.id, later.id] });
  assert.equal(result.expiredCount, 1);
  assert.equal((await load(dueRequest.id)).status, "EXPIRED");
  assert.equal((await load(later.id)).status, "ACCEPTED");
});

test("sweep: a dry run reports what it would do and changes nothing", async () => {
  const dueRequest = await newRequest({ status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_dry", depositStatus: "authorized", depositMode: "authorization" });
  const soon = await newRequest({ depositMethod: "in_person" });
  const stripe = fakeStripe();

  const dryDue = await runRequestExpirySweep(stripe.deps, { now: ONE_SECOND_AFTER, dryRun: true, onlyRequestIds: [dueRequest.id] });
  assert.deepEqual(dryDue.candidates.map((c) => [c.requestId, c.action]), [[dueRequest.id, "expire"]]);
  assert.equal(dryDue.expiredCount, 0);
  assert.equal((await load(dueRequest.id)).status, "DEPOSIT_CONFIRMED");

  const drySoon = await runRequestExpirySweep(stripe.deps, { now: THREE_HOURS_BEFORE, dryRun: true, onlyRequestIds: [soon.id] });
  assert.deepEqual(drySoon.candidates.map((c) => [c.requestId, c.action]), [[soon.id, "remind"]]);
  assert.equal((await notes(soon.id)).length, 0);
  assert.equal((await load(soon.id)).expiryReminderSentAt, null);
  assert.deepEqual(stripe.calls, { cancel: [], refunds: [], capture: [] });
});

test("sweep: expireDryRun reports expiries without applying them, while reminders still go out", async () => {
  const dueRequest = await newRequest({ status: "DEPOSIT_CONFIRMED", depositPaymentIntentId: "pi_exp_dry", depositStatus: "authorized", depositMode: "authorization" });
  const soon = await newRequest({ depositMethod: "in_person" });
  const stripe = fakeStripe();

  const due = await runRequestExpirySweep(stripe.deps, { now: ONE_SECOND_AFTER, expireDryRun: true, onlyRequestIds: [dueRequest.id] });
  assert.deepEqual(due.candidates.map((c) => [c.requestId, c.action]), [[dueRequest.id, "expire"]]);
  assert.equal(due.expiredCount, 0);
  assert.equal(due.dryRun, true);
  assert.equal((await load(dueRequest.id)).status, "DEPOSIT_CONFIRMED");

  const reminded = await runRequestExpirySweep(stripe.deps, { now: THREE_HOURS_BEFORE, expireDryRun: true, onlyRequestIds: [soon.id] });
  assert.equal(reminded.remindedCount, 1);
  assert.equal((await notes(soon.id, "handoff_deadline_reminder")).length, 2);
  assert.deepEqual(stripe.calls, { cancel: [], refunds: [], capture: [] }, "no money moves while expiry is a dry run");
});

test("sweep: reminders can be switched off without touching expiry", async () => {
  const soon = await newRequest({ depositMethod: "in_person" });
  const off = await runRequestExpirySweep(noStripe().deps, { now: THREE_HOURS_BEFORE, reminders: false, onlyRequestIds: [soon.id] });
  assert.equal(off.remindedCount, 0);
  assert.deepEqual(off.candidates, []);
  assert.equal((await notes(soon.id)).length, 0);
  assert.equal((await load(soon.id)).expiryReminderSentAt, null);

  const dueRequest = await newRequest({ depositMethod: "in_person" });
  const expired = await runRequestExpirySweep(noStripe().deps, { now: ONE_SECOND_AFTER, reminders: false, onlyRequestIds: [dueRequest.id] });
  assert.equal(expired.expiredCount, 1);
});

test("sweep: with the default environment (reminders off) nothing is reminded, expiry notices still go out", async () => {
  const defaults = (now: Date, id: number) => ({ ...buildExpirySweepOptions("live", resolveRemindersEnabled(undefined), now), onlyRequestIds: [id] });
  const pushes: number[] = [];
  const deps = { ...noStripe().deps, push: (userId: number) => void pushes.push(userId) };

  const soon = await newRequest({ depositMethod: "in_person" });
  const early = await runRequestExpirySweep(deps, defaults(THREE_HOURS_BEFORE, soon.id));
  assert.equal(early.remindedCount, 0);
  assert.deepEqual(early.candidates, []);
  assert.equal((await notes(soon.id, "handoff_deadline_reminder")).length, 0);
  assert.equal((await load(soon.id)).expiryReminderSentAt, null);
  assert.deepEqual(pushes, []);

  const expired = await runRequestExpirySweep(deps, defaults(ONE_SECOND_AFTER, soon.id));
  assert.equal(expired.expiredCount, 1);
  assert.equal((await load(soon.id)).status, "EXPIRED");
  assert.ok((await notes(soon.id, "request_expired")).length > 0, "the expiry notice still goes out");

  // Switched on, the same sweep reminds again: the reminder code is intact.
  const another = await newRequest({ depositMethod: "in_person" });
  const on = await runRequestExpirySweep(deps, { ...buildExpirySweepOptions("live", resolveRemindersEnabled("on"), THREE_HOURS_BEFORE), onlyRequestIds: [another.id] });
  assert.equal(on.remindedCount, 1);
});

test("sweep: maxCutoffAgeMs leaves long-expired requests for the silent cleanup", async () => {
  const stale = await newRequest({ depositMethod: "in_person" });
  const DAY = 86_400_000;

  const tooOld = await runRequestExpirySweep(noStripe().deps, {
    now: new Date(CUTOFF.getTime() + 4 * DAY),
    maxCutoffAgeMs: 3 * DAY,
    onlyRequestIds: [stale.id],
  });
  assert.deepEqual(tooOld.candidates, []);
  assert.equal(tooOld.expiredCount, 0);
  assert.equal((await load(stale.id)).status, "ACCEPTED");
  assert.equal((await notes(stale.id)).length, 0, "no notification about a request that died days ago");

  const recent = await runRequestExpirySweep(noStripe().deps, {
    now: new Date(CUTOFF.getTime() + 2 * DAY),
    maxCutoffAgeMs: 3 * DAY,
    onlyRequestIds: [stale.id],
  });
  assert.equal(recent.expiredCount, 1);
  assert.equal((await load(stale.id)).status, "EXPIRED");
});
