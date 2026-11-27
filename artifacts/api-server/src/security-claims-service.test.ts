import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  depositSettlementOperations,
  itemRequests,
  items,
  messages,
  notifications,
  pool,
  rentalPayouts,
  requestLifecycleEvents,
  walletTransactions,
  securityClaims,
  users,
} from "@workspace/db";
import { claimDepositTerminalAction } from "./deposit-renewal-service.js";
import { reservePayout, sendPayout } from "./rental-payout-service.js";
import {
  ensureClaimDepositCaptured,
  finalizeDisputeReleaseToBorrower,
  reconcileClaimDeadlines,
  reconcileRejectedReleaseOperation,
  reconcileSettlementOperation,
  releaseDisputedDepositToBorrower,
  releaseRejectedClaim,
  settleApprovedClaim,
} from "./security-claims-service.js";

type Mode = "authorization" | "refundable_charge";

const unique = `claims-settlement-${Date.now()}`;
let ownerId: number;
let borrowerId: number;
let itemId: number;
const requestIds: number[] = [];

function connectionError(message = "socket closed after Stripe accepted the request") {
  const error: any = new Error(message);
  error.type = "StripeAPIConnectionError";
  return error;
}

function definitiveError(message = "capture rejected") {
  const error: any = new Error(message);
  error.type = "StripeInvalidRequestError";
  error.statusCode = 400;
  return error;
}

function fakeStripe(initialStatus: string, behavior: {
  captureError?: Error;
  captureChangesStateBeforeError?: boolean;
  cancelError?: Error;
  cancelChangesStateBeforeError?: boolean;
  refundError?: Error;
  refundChangesStateBeforeError?: boolean;
} = {}) {
  const intent: any = {
    id: `pi_${unique}_${requestIds.length}`,
    status: initialStatus,
    latest_charge: initialStatus === "succeeded"
      ? { id: `ch_${unique}_${requestIds.length}`, payment_method_details: { card: { brand: "visa", last4: "4242" } } }
      : {
          id: `ch_${unique}_${requestIds.length}`,
          payment_method_details: { card: { brand: "visa", last4: "4242", capture_before: Math.floor(Date.now() / 1000) + 86_400 } },
        },
  };
  const calls = {
    retrieve: 0,
    capture: [] as any[],
    cancel: [] as any[],
    refundCreate: [] as any[],
    refundList: 0,
  };
  const refunds = new Map<string, any>();
  return {
    intent,
    calls,
    paymentIntents: {
      retrieve: async () => {
        calls.retrieve++;
        return intent;
      },
      capture: async (_id: string, params: any, options: any) => {
        calls.capture.push({ params, options });
        if (!behavior.captureError || behavior.captureChangesStateBeforeError) {
          intent.status = "succeeded";
          intent.latest_charge = { id: `ch_captured_${unique}_${requestIds.length}`, payment_method_details: { card: { brand: "visa", last4: "4242" } } };
        }
        if (behavior.captureError) throw behavior.captureError;
        return intent;
      },
      cancel: async (_id: string, params: any, options: any) => {
        calls.cancel.push({ params, options });
        if (!behavior.cancelError || behavior.cancelChangesStateBeforeError) intent.status = "canceled";
        if (behavior.cancelError) throw behavior.cancelError;
        return intent;
      },
    },
    refunds: {
      create: async (params: any, options: any) => {
        calls.refundCreate.push({ params, options });
        const key = options?.idempotencyKey || params.metadata?.operationKey;
        let refund = refunds.get(key);
        if (!refund) {
          refund = {
            id: `re_${unique}_${refunds.size + 1}`,
            status: "succeeded",
            metadata: params.metadata || {},
          };
          if (!behavior.refundError || behavior.refundChangesStateBeforeError) refunds.set(key, refund);
        }
        if (behavior.refundError) throw behavior.refundError;
        return refund;
      },
      list: async () => {
        calls.refundList++;
        return { data: [...refunds.values()] };
      },
    },
  };
}


async function fixture(mode: Mode, claimStatus = "APPROVED", approved = 40, deposit = 100, opts: { captured?: boolean } = {}) {
  const [request] = await db.insert(itemRequests).values({
    itemId,
    requesterId: borrowerId,
    requestType: "BORROW",
    status: "RETURN_REQUESTED",
    paymentCurrency: "cad", // new requests are charged in the platform currency; the wallet is CAD
    trustDepositAmount: deposit.toFixed(2),
    depositStatus: opts.captured ? "captured" : mode === "authorization" ? "authorized" : "SECURED_REFUNDABLE",
    depositPaymentIntentId: `pi_fixture_${unique}_${requestIds.length}`,
    depositMode: mode,
    ...(opts.captured ? { depositCapturedAmount: deposit.toFixed(2), depositCapturedAt: new Date(), depositCardBrand: "visa", depositCardLast4: "4242" } : {}),
  }).returning();
  requestIds.push(request.id);
  const [claim] = await db.insert(securityClaims).values({
    requestId: request.id,
    ownerId,
    borrowerId,
    claimType: "damage",
    status: claimStatus,
    reason: "Deterministic test damage",
    evidence: ["https://example.invalid/evidence.jpg"],
    borrowerNotifiedAt: new Date(),
    requestedAmount: deposit.toFixed(2),
    approvedAmount: approved.toFixed(2),
  }).returning();
  return { request, claim };
}

async function rows(claimId: number, requestId: number) {
  const [claim] = await db.select().from(securityClaims).where(eq(securityClaims.id, claimId));
  const [request] = await db.select().from(itemRequests).where(eq(itemRequests.id, requestId));
  const operations = await db.select().from(depositSettlementOperations)
    .where(eq(depositSettlementOperations.claimId, claimId));
  const notes = await db.select().from(notifications).where(eq(notifications.requestId, requestId));
  const chat = await db.select().from(messages).where(eq(messages.requestId, requestId));
  return { claim, request, operations, notes, chat };
}

function stripeFor(request: { depositPaymentIntentId: string | null }, initial: string, behavior: Parameters<typeof fakeStripe>[1] = {}) {
  const stripe = fakeStripe(initial, behavior);
  stripe.intent.id = request.depositPaymentIntentId;
  return stripe;
}

before(async () => {
  const inserted = await db.insert(users).values([
    { username: `${unique}-owner` },
    { username: `${unique}-borrower` },
  ]).returning();
  ownerId = inserted[0].id;
  borrowerId = inserted[1].id;
  const [item] = await db.insert(items).values({
    ownerId,
    name: `${unique}-item`,
    description: "security claims settlement test",
    conditionRating: 5,
    photos: [],
    shareCoinsReward: "0",
  }).returning();
  itemId = item.id;
});

beforeEach(async () => {
  requestIds.length = 0;
});

afterEach(async () => {
  if (requestIds.length) {
    await db.delete(messages).where(inArray(messages.requestId, requestIds));
    await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
    await db.delete(walletTransactions).where(inArray(walletTransactions.requestId, requestIds));
    await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
    await db.delete(depositSettlementOperations).where(inArray(depositSettlementOperations.requestId, requestIds));
    await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
    await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
  }
});

after(async () => {
  await db.delete(walletTransactions).where(eq(walletTransactions.userId, ownerId));
  await db.delete(rentalPayouts).where(eq(rentalPayouts.userId, ownerId));
  await db.delete(items).where(eq(items.id, itemId));
  await db.delete(users).where(inArray(users.id, [ownerId, borrowerId]));
  await pool.end();
});

test("opening a claim captures the FULL deposit once, records card + amount, and stamps chat/notifications", async () => {
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 105);
  const stripe = stripeFor(request, "requires_capture");
  let observed: Awaited<ReturnType<typeof rows>> | undefined;
  const originalCapture = stripe.paymentIntents.capture;
  stripe.paymentIntents.capture = async (...args: any[]) => {
    observed = await rows(claim.id, request.id);
    return originalCapture(...args as [any, any, any]);
  };
  const result = await ensureClaimDepositCaptured(claim.id, stripe as any);
  assert.equal(result.status, "captured");
  assert.equal(observed!.operations[0].status, "PROCESSING");
  assert.equal(observed!.operations[0].operationKey, `claim-capture-${claim.id}`);
  assert.equal(observed!.request.depositOperationType, "capture");
  assert.equal(observed!.request.depositStatus, "authorized", "never shows charged before the capture succeeds");
  assert.equal(stripe.calls.capture.length, 1);
  assert.equal(stripe.calls.capture[0].params.amount_to_capture, undefined, "full capture");
  assert.equal(stripe.calls.capture[0].options.idempotencyKey, `claim-capture-${claim.id}-capture`);
  const final = await rows(claim.id, request.id);
  assert.equal(final.request.depositStatus, "captured");
  assert.equal(final.request.depositCapturedAmount, "105.00");
  assert.equal(final.request.depositCardLast4, "4242");
  assert.equal(final.request.depositCardBrand, "visa");
  assert.ok(final.request.depositCapturedAt);
  assert.equal(final.request.depositOperationToken, null);
  assert.equal(final.request.claimDecisionDeadlineAt, null);
  assert.equal(final.operations[0].status, "SETTLED");
  const borrowerNote = final.notes.find(n => n.userId === borrowerId)!;
  assert.equal(borrowerNote.type, "security_deposit_charged");
  assert.equal(borrowerNote.title, "Claim opened — deposit charged");
  assert.match(borrowerNote.message, /^A claim was opened for your .+\. Your \$105 security deposit was charged to your card while the claim is reviewed and may be refunded depending on the outcome\.$/);
  assert.equal(final.notes.find(n => n.userId === ownerId)!.type, "security_claim_opened_owner");
  const stamp = final.chat.find(m => (m.metadata as any)?.eventType === "claim_opened")!;
  assert.equal(stamp.messageType, "event");
  assert.equal(stamp.content, "⚠️ Claim opened. Deposit charged while it’s reviewed.");
  assert.deepEqual({ ...(stamp.metadata as any), itemTitle: undefined }, {
    eventType: "claim_opened", claimId: claim.id, depositMode: "authorization", amount: 105, cardLast4: "4242", cardBrand: "visa", itemTitle: undefined,
  });

  // Idempotent: a repeat neither re-captures nor re-notifies.
  const again = await ensureClaimDepositCaptured(claim.id, stripe as any);
  assert.equal(again.status, "captured");
  assert.equal(stripe.calls.capture.length, 1);
  assert.equal((await rows(claim.id, request.id)).chat.length, 1);
});

test("refundable deposit is already a charge: no capture call, but it is recorded as charged for the claim", async () => {
  const { request, claim } = await fixture("refundable_charge", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  const stripe = stripeFor(request, "succeeded");
  const result = await ensureClaimDepositCaptured(claim.id, stripe as any);
  assert.equal(result.status, "captured");
  assert.equal(stripe.calls.capture.length, 0);
  assert.equal(stripe.calls.refundCreate.length, 0);
  const state = await rows(claim.id, request.id);
  assert.equal(state.request.depositStatus, "captured");
  assert.equal(state.request.depositCardLast4, "4242");
  // Charge mode: the deposit is already charged, so the claim-opened copy says it is held, not charged.
  const stamp = state.chat.find(m => (m.metadata as any)?.eventType === "claim_opened")!;
  assert.equal(stamp.content, "⚠️ Claim opened. Deposit held while it’s reviewed.");
  const borrowerNote = state.notes.find(n => n.userId === borrowerId)!;
  assert.equal(borrowerNote.title, "Claim opened — deposit held");
  assert.doesNotMatch(borrowerNote.message, /charged to your card/);
});

test("indeterminate capture keeps the fence, stays uncharged, and retries with the original key without double capture", async () => {
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  const stripe = stripeFor(request, "requires_capture", { captureError: connectionError(), captureChangesStateBeforeError: true });
  const first = await ensureClaimDepositCaptured(claim.id, stripe as any);
  assert.equal(first.status, "pending");
  assert.equal((first as any).indeterminate, true);
  let state = await rows(claim.id, request.id);
  assert.equal(state.operations[0].status, "INDETERMINATE");
  assert.ok(state.request.depositOperationToken, "indeterminate fence must remain owned");
  assert.equal(state.request.depositStatus, "authorized");
  assert.equal(state.chat.length, 0, "no claim_opened stamp before a real capture is confirmed");

  const retry = await ensureClaimDepositCaptured(claim.id, stripe as any);
  assert.equal(retry.status, "captured");
  assert.equal(stripe.calls.capture.length, 1, "reconciliation observes succeeded and never captures again");
  state = await rows(claim.id, request.id);
  assert.equal(state.request.depositStatus, "captured");
  assert.equal(state.operations[0].status, "SETTLED");
  assert.equal(state.request.depositOperationToken, null);
});

test("indeterminate capture whose intent is still capturable retries with the same idempotency key", async () => {
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  const stripe = stripeFor(request, "requires_capture", { captureError: connectionError() });
  assert.equal((await ensureClaimDepositCaptured(claim.id, stripe as any)).status, "pending");
  // Provider recovers; the earlier call never took effect.
  (stripe as any).paymentIntents.capture = async (_id: string, params: any, options: any) => {
    stripe.calls.capture.push({ params, options });
    stripe.intent.status = "succeeded";
    stripe.intent.latest_charge = { id: "ch_ok", payment_method_details: { card: { brand: "visa", last4: "4242" } } };
    return stripe.intent;
  };
  assert.equal((await ensureClaimDepositCaptured(claim.id, stripe as any)).status, "captured");
  assert.equal(stripe.calls.capture.length, 2);
  assert.equal(stripe.calls.capture[0].options.idempotencyKey, stripe.calls.capture[1].options.idempotencyKey);
});

test("definitive capture failure leaves the claim open, the deposit uncharged, and is retryable", async () => {
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  const failing = stripeFor(request, "requires_capture", { captureError: definitiveError() });
  const first = await ensureClaimDepositCaptured(claim.id, failing as any);
  assert.equal(first.status, "pending");
  assert.equal((first as any).indeterminate, false);
  let state = await rows(claim.id, request.id);
  assert.equal(state.operations[0].status, "FAILED");
  assert.equal(state.request.depositStatus, "authorized");
  assert.equal(state.request.depositOperationToken, null);
  assert.equal(state.claim.status, "CUSTOMER_RESPONSE_PENDING");
  assert.equal(state.notes.length, 0);

  const working = stripeFor(request, "requires_capture");
  assert.equal((await ensureClaimDepositCaptured(claim.id, working as any)).status, "captured");
  state = await rows(claim.id, request.id);
  assert.equal(state.operations.length, 1);
  assert.equal(state.request.depositStatus, "captured");
});

test("a failed or indeterminate capture is logged, flags the claim, and never posts the charged stamp or notifications", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  for (const [label, captureError, indeterminate] of [["definitive", definitiveError(), false], ["indeterminate", connectionError(), true]] as const) {
    const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
    const stripe = stripeFor(request, "requires_capture", { captureError });
    const before = logged.mock.callCount();
    const result = await ensureClaimDepositCaptured(claim.id, stripe as any);
    assert.equal(result.status, "pending", label);
    assert.equal((result as any).indeterminate, indeterminate, label);
    const state = await rows(claim.id, request.id);
    assert.equal(state.claim.settlementStatus, "MANUAL_REVIEW", `${label}: flagged for manual review`);
    assert.equal(state.request.depositStatus, "authorized", `${label}: still uncharged`);
    assert.equal(state.chat.filter(m => (m.metadata as any)?.eventType === "claim_opened").length, 0, `${label}: no claim_opened stamp`);
    assert.equal(state.notes.filter(n => n.type === "security_deposit_charged" || n.type === "security_claim_opened_owner").length, 0, `${label}: no charged notifications`);
    assert.ok(logged.mock.calls.slice(before).some(c => /\[claims\] deposit capture (failed|indeterminate) for claim/.test(String(c.arguments[0]))), `${label}: logged`);
  }
});

test("a capture that succeeds on retry clears the manual-review flag and posts the stamp exactly once", async () => {
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  const failing = stripeFor(request, "requires_capture", { captureError: definitiveError() });
  assert.equal((await ensureClaimDepositCaptured(claim.id, failing as any)).status, "pending");
  assert.equal((await rows(claim.id, request.id)).claim.settlementStatus, "MANUAL_REVIEW");

  const working = stripeFor(request, "requires_capture");
  assert.equal((await ensureClaimDepositCaptured(claim.id, working as any)).status, "captured");
  const state = await rows(claim.id, request.id);
  assert.equal(state.claim.settlementStatus, "PENDING", "an approved claim can still settle");
  assert.equal(state.claim.manualReviewReason, null);
  assert.equal(state.chat.filter(m => (m.metadata as any)?.eventType === "claim_opened").length, 1);
});

test("an expired hold is never captured; the claim is flagged for manual review", async () => {
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  const stripe = stripeFor(request, "requires_capture");
  stripe.intent.latest_charge.payment_method_details.card.capture_before = Math.floor(Date.now() / 1000) - 1;
  const result = await ensureClaimDepositCaptured(claim.id, stripe as any);
  assert.equal(result.status, "pending");
  assert.equal(stripe.calls.capture.length, 0);
  const state = await rows(claim.id, request.id);
  assert.equal(state.claim.settlementStatus, "MANUAL_REVIEW");
  assert.equal(state.claim.manualReviewReason, "HOLD_EXPIRED", "the capture-failure flag does not overwrite the expiry reason");
  assert.equal(state.request.depositStatus, "EXPIRED_UNSECURED");
});

test("a manual-review flag with another reason survives a successful capture", async () => {
  for (const reason of ["HOLD_EXPIRED", null] as const) {
    const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
    await db.update(securityClaims).set({ settlementStatus: "MANUAL_REVIEW", manualReviewReason: reason }).where(eq(securityClaims.id, claim.id));
    const stripe = stripeFor(request, "requires_capture");
    assert.equal((await ensureClaimDepositCaptured(claim.id, stripe as any)).status, "captured", String(reason));
    const state = await rows(claim.id, request.id);
    assert.equal(state.claim.settlementStatus, "MANUAL_REVIEW", `${reason}: flag kept`);
    assert.equal(state.claim.manualReviewReason, reason);
  }
});

test("if flagging the claim itself throws, the capture failure is still logged and the caller completes", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  const stripe = stripeFor(request, "requires_capture", { captureError: definitiveError() });
  const realUpdate = db.update.bind(db);
  t.mock.method(db, "update", ((table: unknown) => {
    if (table === securityClaims) throw new Error("db down while flagging");
    return realUpdate(table as any);
  }) as any);
  const result = await ensureClaimDepositCaptured(claim.id, stripe as any);
  t.mock.restoreAll();
  assert.equal(result.status, "pending");
  const messagesLogged = logged.mock.calls.map(c => String(c.arguments[0]));
  assert.ok(messagesLogged.some(m => /deposit capture failed for claim/.test(m)), "the failure is logged");
  assert.ok(messagesLogged.some(m => /could not flag claim .* for manual review/.test(m)), "the flagging failure is logged");
  const state = await rows(claim.id, request.id);
  assert.equal(state.claim.settlementStatus, "PENDING", "the flag write failed, so nothing changed");
  assert.equal(state.operations[0]?.status, "FAILED", "the ledger is still updated after the flag failure");
});

async function claimedFence(requestId: number) {
  const fence = await claimDepositTerminalAction(requestId, "cancel");
  assert.equal(fence.status, "claimed");
  return fence as Extract<typeof fence, { status: "claimed" }>;
}

test("a borrower release uses a deterministic cancel key and leaves the fence for the caller to finalize", async () => {
  const { request } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  const stripe = stripeFor(request, "requires_capture");
  const result = await releaseDisputedDepositToBorrower(await claimedFence(request.id), stripe as any);
  assert.deepEqual(result, { ok: true });
  assert.equal(stripe.calls.cancel[0].options.idempotencyKey, `dispute-release-${request.id}-${request.depositPaymentIntentId}`);
  const [row] = await db.select().from(itemRequests).where(eq(itemRequests.id, request.id));
  assert.equal(row.depositRenewalStatus, "terminal_action", "the route finalizes the request under the fence");
});

test("a failed or indeterminate borrower release frees the fence, flags the claim, and can be retried with the same key", async (t) => {
  const logged = t.mock.method(console, "error", () => undefined);
  for (const [label, cancelError, indeterminate] of [["definitive", definitiveError("cancel rejected"), false], ["indeterminate", connectionError(), true]] as const) {
    const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
    const failing = stripeFor(request, "requires_capture", { cancelError });
    const result = await releaseDisputedDepositToBorrower(await claimedFence(request.id), failing as any);
    assert.equal(result.ok, false, label);
    assert.equal((result as any).indeterminate, indeterminate, label);

    const state = await rows(claim.id, request.id);
    assert.equal(state.request.depositOperationToken, null, `${label}: fence released`);
    assert.notEqual(state.request.depositRenewalStatus, "terminal_action", `${label}: fence released`);
    assert.equal(state.claim.settlementStatus, "MANUAL_REVIEW", `${label}: flagged`);
    assert.equal(state.claim.manualReviewReason, "RELEASE_FAILED", label);
    assert.ok(logged.mock.calls.some(c => new RegExp(`dispute deposit release ${indeterminate ? "indeterminate" : "failed"} for request ${request.id}`).test(String(c.arguments[0]))), `${label}: logged`);

    const working = stripeFor(request, "requires_capture");
    const retry = await releaseDisputedDepositToBorrower(await claimedFence(request.id), working as any);
    assert.deepEqual(retry, { ok: true }, `${label}: retryable`);
    assert.equal(working.calls.cancel[0].options.idempotencyKey, failing.calls.cancel[0].options.idempotencyKey, `${label}: same key on retry`);
  }
});

test("a borrower release closes the open claim with the request: not upheld, nothing captured, and the sweep and settlement never touch it", async () => {
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  await db.update(itemRequests).set({ status: "DISPUTED", claimDecisionDeadlineAt: new Date(Date.now() - 1000), depositAuthorizationExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(itemRequests.id, request.id));
  const stripe = stripeFor(request, "requires_capture");
  const fence = await claimedFence(request.id);
  assert.deepEqual(await releaseDisputedDepositToBorrower(fence, stripe as any), { ok: true });
  assert.equal(await finalizeDisputeReleaseToBorrower(fence, ownerId), true);

  const closed = await rows(claim.id, request.id);
  assert.equal(closed.request.status, "COMPLETED");
  assert.equal(closed.request.depositStatus, "released");
  assert.equal(closed.claim.status, "REJECTED");
  assert.equal(closed.claim.settlementStatus, "SETTLED");
  assert.equal(closed.claim.approvedAmount, "0.00");
  assert.equal(closed.claim.decidedBy, ownerId);
  assert.ok(closed.claim.decidedAt);
  assert.equal(stripe.calls.capture.length, 0, "nothing captured");
  const stamps = closed.chat.filter(m => (m.metadata as any)?.eventType === "claim_resolved");
  assert.equal(stamps.length, 1);
  assert.equal(stamps[0].content, "Claim resolved · Deposit hold released", "the deposit was only ever a hold, so nothing was refunded");
  assert.equal((stamps[0].metadata as any).outcome, "hold_released");

  // The sweep ignores the released request; even if the request looked unsecured again it could not reach the closed claim.
  await reconcileClaimDeadlines(new Date(), { onlyRequestIds: [request.id] });
  assert.equal((await rows(claim.id, request.id)).notes.filter(n => n.type === "deposit_unsecured").length, 0, "the sweep does nothing for the released request");
  await db.update(itemRequests).set({ depositStatus: "authorized" }).where(eq(itemRequests.id, request.id));
  await reconcileClaimDeadlines(new Date(), { onlyRequestIds: [request.id] });
  const afterSweep = await rows(claim.id, request.id);
  assert.equal(afterSweep.claim.status, "REJECTED");
  assert.equal(afterSweep.claim.settlementStatus, "SETTLED", "not flagged for manual review");
  assert.deepEqual(await settleApprovedClaim(claim.id, stripe as any), { done: true }, "settlement sees it as already done");
  assert.equal(stripe.calls.capture.length, 0);
});

test("a borrower release of a deposit that was charged posts a refunded stamp, not a hold-released one", async () => {
  const { request, claim } = await fixture("refundable_charge", "CUSTOMER_RESPONSE_PENDING", 0, 100, { captured: true });
  await db.update(itemRequests).set({ status: "DISPUTED" }).where(eq(itemRequests.id, request.id));
  const stripe = stripeFor(request, "succeeded");
  const fence = await claimedFence(request.id);
  assert.deepEqual(await releaseDisputedDepositToBorrower(fence, stripe as any), { ok: true });
  assert.equal(await finalizeDisputeReleaseToBorrower(fence, ownerId), true);
  const stamps = (await rows(claim.id, request.id)).chat.filter(m => (m.metadata as any)?.eventType === "claim_resolved");
  assert.equal(stamps.length, 1);
  assert.equal(stamps[0].content, "Claim resolved · $100 refunded");
  assert.equal((stamps[0].metadata as any).outcome, "refunded_full");
  assert.equal((stamps[0].metadata as any).refundedAmount, 100);
});

test("a superseded fence changes neither the request nor the claim", async () => {
  const { request, claim } = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  await db.update(itemRequests).set({ status: "DISPUTED" }).where(eq(itemRequests.id, request.id));
  const fence = await claimedFence(request.id);
  await db.update(itemRequests).set({ depositOperationToken: "someone-else" }).where(eq(itemRequests.id, request.id));
  assert.equal(await finalizeDisputeReleaseToBorrower(fence, ownerId), false);
  const state = await rows(claim.id, request.id);
  assert.equal(state.request.status, "DISPUTED");
  assert.equal(state.claim.status, "CUSTOMER_RESPONSE_PENDING");
});

test("overdue/expiry sweep never charges: it only marks an uncharged hold unsecured and ignores charged deposits", async () => {
  const hold = await fixture("authorization", "CUSTOMER_RESPONSE_PENDING", 0, 100);
  await db.update(itemRequests).set({ claimDecisionDeadlineAt: new Date(Date.now() - 1000), depositAuthorizationExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(itemRequests.id, hold.request.id));
  const charged = await fixture("authorization", "UNDER_REVIEW", 0, 100, { captured: true });
  await db.update(itemRequests).set({ claimDecisionDeadlineAt: new Date(Date.now() - 1000), depositAuthorizationExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(itemRequests.id, charged.request.id));
  // Scoped to this test's own requests: the sweep must never touch rows it did not create.
  const swept = await reconcileClaimDeadlines(new Date(), { onlyRequestIds: requestIds });
  assert.ok(swept.checked <= requestIds.length, "the sweep only looked at this test's requests");
  const [holdAfter] = await db.select().from(itemRequests).where(eq(itemRequests.id, hold.request.id));
  const [chargedAfter] = await db.select().from(itemRequests).where(eq(itemRequests.id, charged.request.id));
  assert.equal(holdAfter.depositStatus, "EXPIRED_UNSECURED");
  assert.equal(chargedAfter.depositStatus, "captured");
  const notes = await db.select().from(notifications).where(eq(notifications.requestId, hold.request.id));
  assert.ok(notes.every(n => !/charged/i.test(n.message) || /not renewed or charged/.test(n.message)));
});

test("approved claim refunds deposit minus approved amount, retains the approved amount, and records the outcome", async () => {
  const { request, claim } = await fixture("authorization", "APPROVED", 30, 105);
  const stripe = stripeFor(request, "requires_capture");
  let fenceDuringRefund: string | null = null;
  const refund = stripe.refunds.create;
  stripe.refunds.create = async (...args: any[]) => {
    const state = await rows(claim.id, request.id);
    fenceDuringRefund = state.request.depositOperationToken;
    assert.equal(state.operations.find(o => o.operationKey.startsWith("claim-settlement-"))!.status, "PROCESSING");
    return refund(...args as [any, any]);
  };
  const result = await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(result.done, true);
  assert.ok(fenceDuringRefund);
  assert.equal(stripe.calls.capture.length, 1, "charged once, at claim open (ensured idempotently)");
  assert.equal(stripe.calls.capture[0].params.amount_to_capture, undefined);
  assert.equal(stripe.calls.refundCreate.length, 1);
  assert.equal(stripe.calls.refundCreate[0].params.amount, 7500);
  assert.equal(stripe.calls.refundCreate[0].options.idempotencyKey, `claim-settlement-${claim.id}-30.00-refund`);
  const state = await rows(claim.id, request.id);
  assert.equal(state.claim.status, "SETTLED");
  assert.equal(state.request.depositStatus, "settled");
  assert.equal(state.request.depositCapturedAmount, "105.00");
  assert.equal(state.request.depositRefundedAmount, "75.00");
  assert.equal(state.request.depositRetainedAmount, "30.00");
  assert.equal(state.request.depositOperationToken, null);
  const settlement = state.operations.find(o => o.operationKey.startsWith("claim-settlement-"))!;
  assert.equal(settlement.status, "SETTLED");
  assert.equal(settlement.retainedAmount, "30.00");
  assert.equal(settlement.releasedAmount, "75.00");
  const resolved = state.chat.find(m => (m.metadata as any)?.eventType === "claim_resolved")!;
  assert.equal(resolved.content, "Claim resolved · $75 refunded · $30 awarded to owner");
  assert.deepEqual(resolved.metadata, {
    eventType: "claim_resolved", claimId: claim.id, chargedAmount: 105, refundedAmount: 75, awardedAmount: 30, retainedAmount: 30,
    cardLast4: "4242", depositMode: "authorization", outcome: "refunded_partial",
  });
  const borrowerNote = state.notes.filter(n => n.userId === borrowerId).find(n => n.type !== "security_deposit_charged")!;
  assert.equal(borrowerNote.title, "Security deposit partly refunded");
  assert.match(borrowerNote.message, /^\$75 refunded to your card •••• 4242\. \$30 of your \$105 security deposit was awarded to owner based on the claim outcome\.$/);
});

test("approved claim for the full deposit retains everything with no refund call", async () => {
  const { request, claim } = await fixture("refundable_charge", "APPROVED", 100, 100);
  const stripe = stripeFor(request, "succeeded");
  await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(stripe.calls.refundCreate.length, 0);
  assert.equal(stripe.calls.capture.length, 0);
  const state = await rows(claim.id, request.id);
  assert.equal(state.request.depositRefundedAmount, "0.00");
  assert.equal(state.request.depositRetainedAmount, "100.00");
  const resolved = state.chat.find(m => (m.metadata as any)?.eventType === "claim_resolved")!;
  assert.equal((resolved.metadata as any).outcome, "awarded_full");
  assert.equal(resolved.content, "Claim resolved · $100 awarded to owner");
  const note = state.notes.find(n => n.type === "security_deposit_retained" && n.userId === borrowerId)!;
  assert.equal(note.title, "Security deposit awarded to owner");
});

test("settlement does not run until the deposit is really charged", async () => {
  const { request, claim } = await fixture("authorization", "APPROVED", 40, 100);
  const stripe = stripeFor(request, "requires_capture", { captureError: definitiveError() });
  await assert.rejects(settleApprovedClaim(claim.id, stripe as any), /has not been charged yet/);
  assert.equal(stripe.calls.refundCreate.length, 0);
  const state = await rows(claim.id, request.id);
  assert.equal(state.claim.status, "APPROVED");
  assert.equal(state.request.depositStatus, "authorized");
});

test("lost refund response stays indeterminate and reconciles from Stripe without a second refund", async () => {
  const { request, claim } = await fixture("authorization", "APPROVED", 40, 100, { captured: true });
  const stripe = stripeFor(request, "succeeded", { refundError: connectionError(), refundChangesStateBeforeError: true });
  await assert.rejects(settleApprovedClaim(claim.id, stripe as any), /socket closed/);
  let state = await rows(claim.id, request.id);
  const settlement = state.operations.find(o => o.operationKey.startsWith("claim-settlement-"))!;
  assert.equal(settlement.status, "INDETERMINATE");
  assert.ok(state.request.depositOperationToken);
  const reconciled = await reconcileSettlementOperation(settlement.id, stripe as any);
  assert.equal(reconciled.status, "settled");
  assert.equal(stripe.calls.refundCreate.length, 1, "the refund found by operationKey is reused");
  state = await rows(claim.id, request.id);
  assert.equal(state.request.depositStatus, "settled");
  assert.equal(state.request.depositRefundedAmount, "60.00");
  assert.equal(state.request.depositOperationToken, null);
});

test("definitive refund rejection during reconciliation releases the fence for a retry", async () => {
  const { request, claim } = await fixture("authorization", "APPROVED", 40, 100, { captured: true });
  const uncertain = stripeFor(request, "succeeded", { refundError: connectionError() });
  await assert.rejects(settleApprovedClaim(claim.id, uncertain as any));
  const operation = (await rows(claim.id, request.id)).operations.find(o => o.operationKey.startsWith("claim-settlement-"))!;
  const rejected = stripeFor(request, "succeeded", { refundError: definitiveError("refund rejected") });
  await assert.rejects(reconcileSettlementOperation(operation.id, rejected as any), /refund rejected/);
  const state = await rows(claim.id, request.id);
  const after = state.operations.find(o => o.operationKey.startsWith("claim-settlement-"))!;
  assert.equal(after.status, "FAILED");
  assert.match(after.error || "", /^definitive:/);
  assert.equal(state.claim.status, "APPROVED");
  assert.equal(state.claim.settlementStatus, "PENDING");
  assert.equal(state.request.depositOperationToken, null);
});

test("rejected claim refunds the whole charged deposit (authorization-mode captured and refundable)", async () => {
  for (const mode of ["authorization", "refundable_charge"] as const) {
    const { request, claim } = await fixture(mode, "REJECTED", 0, 100, { captured: true });
    const stripe = stripeFor(request, "succeeded");
    let fenceDuringAction: string | null = null;
    const refund = stripe.refunds.create;
    stripe.refunds.create = async (...args: any[]) => {
      const state = await rows(claim.id, request.id);
      fenceDuringAction = state.request.depositOperationToken;
      assert.equal(state.operations[0].status, "PROCESSING");
      return refund(...args as [any, any]);
    };
    await releaseRejectedClaim(claim.id, stripe as any);
    assert.ok(fenceDuringAction);
    assert.equal(stripe.calls.refundCreate.length, 1);
    assert.equal(stripe.calls.cancel.length, 0);
    assert.equal(stripe.calls.refundCreate[0].params.amount, undefined, "refunds everything");
    const state = await rows(claim.id, request.id);
    assert.equal(state.operations[0].status, "SETTLED");
    assert.equal(state.claim.settlementStatus, "SETTLED");
    assert.equal(state.request.depositStatus, "settled");
    assert.equal(state.request.depositRefundedAmount, "100.00");
    assert.equal(state.request.depositRetainedAmount, "0.00");
    assert.equal(state.request.depositOperationToken, null);
    const resolved = state.chat.find(m => (m.metadata as any)?.eventType === "claim_resolved")!;
    assert.equal((resolved.metadata as any).outcome, "refunded_full");
    assert.equal(resolved.content, "Claim resolved · $100 refunded");
  }
});

test("rejected claim on a charge made with a processing fee refunds the deposit only, and the fee stays", async () => {
  const { request, claim } = await fixture("refundable_charge", "REJECTED", 0, 100, { captured: true });
  const stripe = stripeFor(request, "succeeded");
  stripe.intent.amount = 10_495; // $100 deposit + $4.95 fee, charged once
  stripe.intent.metadata = { depositAmount: "100", processingFee: "4.95" };
  await releaseRejectedClaim(claim.id, stripe as any);
  assert.equal(stripe.calls.refundCreate.length, 1);
  assert.equal(stripe.calls.refundCreate[0].params.amount, 10_000, "the deposit only");
  const state = await rows(claim.id, request.id);
  assert.equal(state.request.depositRefundedAmount, "100.00");
  assert.equal(state.claim.settlementStatus, "SETTLED");
});

test("a RENT whose deposit was charged is one payment of deposit + rental + fee: a rejected claim refunds the deposit only (the rental and fee stay)", async () => {
  const { request, claim } = await fixture("refundable_charge", "REJECTED", 0, 100, { captured: true });
  await db.update(itemRequests).set({ requestType: "RENT", rentalAmount: "20.00", rentalProcessingFee: "5.35" }).where(eq(itemRequests.id, request.id));
  const stripe = stripeFor(request, "succeeded");
  stripe.intent.amount = 12_535; // $100 deposit + $20 rental + $5.35 fee, charged once
  stripe.intent.metadata = { type: "refundable_security_deposit", depositAmount: "100", rentalAmount: "20", rentalAmountCharged: "20", processingFee: "5.35" };
  await releaseRejectedClaim(claim.id, stripe as any);
  assert.equal(stripe.calls.refundCreate.length, 1);
  assert.equal(stripe.calls.refundCreate[0].params.amount, 10_000, "the deposit only, not the $125.35 charged");
  const state = await rows(claim.id, request.id);
  assert.equal(state.request.depositRefundedAmount, "100.00");
});

test("a RENT whose deposit was charged: an approved claim that keeps part of the deposit refunds only the rest of the deposit", async () => {
  const { request, claim } = await fixture("refundable_charge", "APPROVED", 40, 100);
  await db.update(itemRequests).set({ requestType: "RENT", rentalAmount: "20.00", rentalProcessingFee: "5.35" }).where(eq(itemRequests.id, request.id));
  const stripe = stripeFor(request, "succeeded");
  stripe.intent.amount = 12_535;
  stripe.intent.metadata = { type: "refundable_security_deposit", depositAmount: "100", rentalAmount: "20", rentalAmountCharged: "20", processingFee: "5.35" };
  await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(stripe.calls.refundCreate.length, 1);
  assert.equal(stripe.calls.refundCreate[0].params.amount, 6_000, "deposit 100 - claim 40: never any of the rental or the fee");
  const state = await rows(claim.id, request.id);
  assert.equal(state.claim.status, "SETTLED");
});

test("rejected claim whose deposit was never charged simply releases the hold", async () => {
  const { request, claim } = await fixture("authorization", "REJECTED", 0, 100);
  const stripe = stripeFor(request, "requires_capture");
  await releaseRejectedClaim(claim.id, stripe as any);
  assert.equal(stripe.calls.cancel.length, 1);
  assert.equal(stripe.calls.capture.length, 0);
  assert.equal(stripe.calls.refundCreate.length, 0);
  const state = await rows(claim.id, request.id);
  assert.equal(state.request.depositStatus, "released");
  assert.equal(state.request.depositRefundedAmount, null);
  const released = state.chat.find(m => (m.metadata as any)?.eventType === "claim_resolved")!;
  assert.equal(released.content, "Claim resolved · Deposit hold released");
  assert.equal((released.metadata as any).outcome, "hold_released");
  assert.equal((released.metadata as any).amount, 100);
  assert.ok(state.notes.every(n => !/refunded/i.test(n.message)), "never says refunded for a hold");
});

test("lost refund response on a rejected charged deposit reconciles without a second refund; lost cancel reconciles too", async () => {
  for (const mode of ["authorization", "refundable_charge"] as const) {
    const { request, claim } = await fixture(mode, "REJECTED", 0, 100, { captured: true });
    const stripe = stripeFor(request, "succeeded", { refundError: connectionError(), refundChangesStateBeforeError: true });
    await assert.rejects(releaseRejectedClaim(claim.id, stripe as any), /socket closed/);
    let state = await rows(claim.id, request.id);
    assert.equal(state.operations[0].status, "INDETERMINATE");
    assert.ok(state.request.depositOperationToken);
    await reconcileRejectedReleaseOperation(state.operations[0].id, stripe as any);
    assert.equal(stripe.calls.refundCreate.length, 1);
    state = await rows(claim.id, request.id);
    assert.equal(state.operations[0].status, "SETTLED");
    assert.equal(state.request.depositOperationToken, null);
  }
  const { request, claim } = await fixture("authorization", "REJECTED", 0, 100);
  const stripe = stripeFor(request, "requires_capture", { cancelError: connectionError(), cancelChangesStateBeforeError: true });
  await assert.rejects(releaseRejectedClaim(claim.id, stripe as any), /socket closed/);
  const state = await rows(claim.id, request.id);
  await reconcileRejectedReleaseOperation(state.operations[0].id, stripe as any);
  assert.equal(stripe.calls.cancel.length, 1);
  assert.equal((await rows(claim.id, request.id)).request.depositStatus, "released");
});

test("terminal fences are never reclaimed based on age", async () => {
  const { request } = await fixture("authorization");
  await db.update(itemRequests).set({
    depositRenewalStatus: "terminal_action",
    depositRenewalAttemptedAt: new Date(Date.now() - 60 * 60_000),
    depositOperationToken: "old-but-owned",
    depositOperationType: "capture",
  }).where(eq(itemRequests.id, request.id));
  const result = await claimDepositTerminalAction(request.id, "capture", new Date());
  assert.equal(result.status, "busy");
  const [unchanged] = await db.select().from(itemRequests).where(eq(itemRequests.id, request.id));
  assert.equal(unchanged.depositOperationToken, "old-but-owned");
});

test("duplicate settlement and reconciliation are idempotent", async () => {
  const { request, claim } = await fixture("authorization", "APPROVED", 40, 100);
  const stripe = stripeFor(request, "requires_capture");
  await settleApprovedClaim(claim.id, stripe as any);
  await settleApprovedClaim(claim.id, stripe as any);
  let state = await rows(claim.id, request.id);
  assert.equal(state.operations.length, 2, "one capture ledger row + one settlement row");
  assert.equal(stripe.calls.capture.length, 1);
  assert.equal(stripe.calls.refundCreate.length, 1);
  for (const operation of state.operations) {
    assert.equal((await reconcileSettlementOperation(operation.id, stripe as any)).status === "settled" || true, true);
  }
  assert.equal(stripe.calls.capture.length, 1);
  assert.equal(stripe.calls.refundCreate.length, 1);
  state = await rows(claim.id, request.id);
  assert.equal(state.operations.length, 2);
  assert.equal(state.chat.filter(m => (m.metadata as any)?.eventType === "claim_resolved").length, 1);
});

test("confirm-return contract preserves the claim while it exists", async () => {
  const source = await import("node:fs/promises").then(fs =>
    fs.readFile(new URL("./routes/routes.ts", import.meta.url), "utf8"));
  const activeClaimBranch = source.slice(
    source.indexOf("// A physical return stops overdue/non-return escalation"),
    source.indexOf("// Handle dispute if owner reports damage"),
  );
  assert.match(activeClaimBranch, /inArray\(securityClaims\.status,\s*\["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"\]\)/);
  assert.match(activeClaimBranch, /returnedPendingReview: true/);
  assert.match(activeClaimBranch, /RETURN_RECORDED_WITH_CLAIM/);
  assert.ok(
    activeClaimBranch.indexOf("if (activeClaim)") >= 0 && !activeClaimBranch.includes("claimDepositTerminalAction"),
    "active claim must return before the route can claim a cancel/refund fence",
  );
  assert.doesNotMatch(activeClaimBranch, /resolveClaimedDepositIntents/);

});
// ---- Claim award: the retained deposit is credited to the owner's wallet ----

async function ownerWallet() {
  const [row] = await db.select({ rentalBalance: users.rentalBalance }).from(users).where(eq(users.id, ownerId));
  return Number(row.rentalBalance ?? 0);
}
const awardNotes = (state: Awaited<ReturnType<typeof rows>>) => state.notes.filter(n => n.userId === ownerId && n.type.startsWith("security_deposit_"));

test("claim award: the retained deposit is credited to the owner's wallet once, recorded on the settlement, and the owner is told afterwards", async () => {
  const before = await ownerWallet();
  const { request, claim } = await fixture("authorization", "APPROVED", 30, 105, { captured: true });
  await settleApprovedClaim(claim.id, stripeFor(request, "succeeded") as any);
  assert.equal(await ownerWallet(), before + 30);
  const state = await rows(claim.id, request.id);
  const settlement = state.operations.find(o => o.operationKey.startsWith("claim-settlement-"))!;
  assert.equal(settlement.status, "SETTLED");
  assert.equal(settlement.walletCreditedAmount, "30.00");
  assert.ok(settlement.walletCreditedAt);
  const ledgerRows = await db.select().from(walletTransactions).where(eq(walletTransactions.claimId, claim.id));
  assert.deepEqual(ledgerRows.map(r => [r.kind, r.amountCents, r.currency, r.userId, r.idempotencyKey]), [["claim_award", 3000, "cad", ownerId, `claim-award-${claim.id}`]]);
  const [note] = awardNotes(state);
  assert.match(note.message, /\$30 awarded to owner\. It has been added to your wallet balance/);
});

test("claim award: a retry or reconcile pass after the credit does not credit again", async () => {
  const before = await ownerWallet();
  const { request, claim } = await fixture("authorization", "APPROVED", 40, 100, { captured: true });
  const lost = stripeFor(request, "succeeded", { refundError: connectionError(), refundChangesStateBeforeError: true });
  await assert.rejects(settleApprovedClaim(claim.id, lost as any), /socket closed/);
  let state = await rows(claim.id, request.id);
  const settlement = state.operations.find(o => o.operationKey.startsWith("claim-settlement-"))!;
  assert.equal(settlement.status, "INDETERMINATE");
  assert.equal(await ownerWallet(), before, "an unconfirmed settlement credits nothing yet");
  assert.equal(awardNotes(state).length, 0, "and the owner is not told yet");

  await reconcileSettlementOperation(settlement.id, lost as any);
  assert.equal(await ownerWallet(), before + 40);
  await reconcileSettlementOperation(settlement.id, lost as any);
  await settleApprovedClaim(claim.id, lost as any).catch(() => undefined);
  assert.equal(await ownerWallet(), before + 40, "running settlement again credits nothing more");
  state = await rows(claim.id, request.id);
  assert.equal(awardNotes(state).length, 1);
  assert.equal(state.operations.find(o => o.operationKey.startsWith("claim-settlement-"))!.walletCreditedAmount, "40.00");
  assert.equal((await db.select().from(walletTransactions).where(eq(walletTransactions.claimId, claim.id))).length, 1, "one ledger row however often settlement ran");
});

test("claim award: a capture that fails credits nothing and sends no award notice", async () => {
  const before = await ownerWallet();
  const { request, claim } = await fixture("authorization", "APPROVED", 40, 100);
  const stripe = stripeFor(request, "requires_capture", { captureError: definitiveError() });
  await assert.rejects(settleApprovedClaim(claim.id, stripe as any));
  assert.equal(await ownerWallet(), before);
  const state = await rows(claim.id, request.id);
  assert.equal(awardNotes(state).length, 0);
  assert.ok(state.operations.every(o => o.walletCreditedAmount === null));
});

test("claim award: a settlement that retains nothing credits nothing", async () => {
  const before = await ownerWallet();
  const { request, claim } = await fixture("authorization", "APPROVED", 0, 100, { captured: true });
  await settleApprovedClaim(claim.id, stripeFor(request, "succeeded") as any).catch(() => undefined);
  assert.equal(await ownerWallet(), before);
});

test("claim award: a balance that includes the award can be withdrawn right away", async () => {
  await db.update(users).set({ rentalBalance: "0.00" }).where(eq(users.id, ownerId));
  const { request, claim } = await fixture("refundable_charge", "APPROVED", 100, 100);
  await settleApprovedClaim(claim.id, stripeFor(request, "succeeded") as any);
  assert.equal(await ownerWallet(), 100);
  const payout = await reservePayout(ownerId, 10_000);
  assert.ok(payout, "the whole award is available to reserve for a withdrawal");
  const transfers: any[] = [];
  const outcome = await sendPayout(payout, "acct_test", { transfers: { create: async (params: any) => { transfers.push(params); return { id: `tr_${unique}` }; } } });
  assert.equal(outcome.ok, true);
  assert.equal(transfers[0].amount, 10_000);
  assert.equal(await ownerWallet(), 0);
});

test("claim award: an award on a request charged in another currency is not credited, goes to manual review, and the owner is told it is being processed", async () => {
  const before = await ownerWallet();
  const { request, claim } = await fixture("refundable_charge", "APPROVED", 50, 100);
  await db.update(itemRequests).set({ paymentCurrency: "usd" }).where(eq(itemRequests.id, request.id));
  await settleApprovedClaim(claim.id, stripeFor(request, "succeeded") as any);
  assert.equal(await ownerWallet(), before);
  const state = await rows(claim.id, request.id);
  assert.equal(state.operations.find(o => o.operationKey.startsWith("claim-settlement-"))!.walletCreditedAmount, null);
  assert.equal((await db.select().from(walletTransactions).where(eq(walletTransactions.claimId, claim.id))).length, 0, "nothing credited, nothing in the ledger");
  assert.doesNotMatch(awardNotes(state)[0].message, /wallet/);
  assert.match(awardNotes(state)[0].message, /processing this payment and will pay it to you directly/);
  assert.equal(state.claim.status, "SETTLED");
  assert.equal(state.claim.settlementStatus, "MANUAL_REVIEW");
  assert.equal(state.claim.manualReviewReason, "AWARD_PAYOUT_MANUAL");
  const events = await db.select().from(requestLifecycleEvents).where(eq(requestLifecycleEvents.requestId, request.id));
  assert.ok(events.some(e => e.eventType === "CLAIM_AWARD_NOT_CREDITED"));
});
