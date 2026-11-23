import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import {
  db,
  depositSettlementOperations,
  itemRequests,
  items,
  messages,
  notifications,
  pool,
  requestLifecycleEvents,
  securityClaims,
  users,
  walletTransactions,
} from "@workspace/db";
import {
  ADDITIONAL_CHARGE_MAX_ATTEMPTS,
  ADDITIONAL_CHARGE_RETRY_DELAYS_MS,
  BORROWING_RESTRICTED_REASON,
  additionalChargeKey,
  chargeAdditionalForClaim,
  claimCeiling,
  computeRecovery,
  retryAdditionalCharges,
} from "./non-return-recovery.js";
import { settleApprovedClaim } from "./security-claims-service.js";

// Non-return recovery: the deposit is applied first, the unused part refunded, and only the approved loss above the deposit
// (never above the maximum the borrower acknowledged) is charged to their saved card, off-session, exactly once.

const unique = `non-return-${Date.now()}`;
let ownerId: number;
let borrowerId: number;
let itemId: number;
const requestIds: number[] = [];

// ── The split ──────────────────────────────────────────────────────────────────

test("computeRecovery: approved = max charges the whole difference above the deposit and refunds nothing", () => {
  assert.deepEqual(computeRecovery({ deposit: 100, approvedLoss: 300, maxLiability: 300 }), { cappedLoss: 300, depositApplied: 100, refund: 0, additional: 200 });
});

test("computeRecovery: approved between the deposit and the max charges only the approved difference (the max is a ceiling, not a default)", () => {
  assert.deepEqual(computeRecovery({ deposit: 100, approvedLoss: 220, maxLiability: 300 }), { cappedLoss: 220, depositApplied: 100, refund: 0, additional: 120 });
});

test("computeRecovery: approved below the deposit keeps only what was approved, refunds the rest and charges nothing more", () => {
  assert.deepEqual(computeRecovery({ deposit: 100, approvedLoss: 40, maxLiability: 300 }), { cappedLoss: 40, depositApplied: 40, refund: 60, additional: 0 });
});

test("computeRecovery: approved above the max is capped at the max", () => {
  assert.deepEqual(computeRecovery({ deposit: 100, approvedLoss: 500, maxLiability: 300 }), { cappedLoss: 300, depositApplied: 100, refund: 0, additional: 200 });
});

test("computeRecovery: no recorded maximum means the deposit is the ceiling", () => {
  assert.deepEqual(computeRecovery({ deposit: 100, approvedLoss: 250, maxLiability: null }), { cappedLoss: 100, depositApplied: 100, refund: 0, additional: 0 });
});

test("claimCeiling: only non-return and lost claims may go above the deposit, up to the maximum", () => {
  assert.equal(claimCeiling("non_return", 100, 300), 300);
  assert.equal(claimCeiling("lost", 100, 300), 300);
  assert.equal(claimCeiling("damage", 100, 300), 100);
  assert.equal(claimCeiling("missing_parts", 100, 300), 100);
  assert.equal(claimCeiling("non_return", 100, null), 100, "a request made before the maximum was recorded");
  assert.equal(claimCeiling("non_return", 100, 60), 100, "never below the deposit");
});

// ── Settlement and the extra charge ───────────────────────────────────────────

function connectionError(message = "socket closed after Stripe accepted the request") {
  const error: any = new Error(message);
  error.type = "StripeAPIConnectionError";
  return error;
}

function cardDeclined() {
  const error: any = new Error("Your card was declined.");
  error.type = "StripeCardError";
  error.statusCode = 402;
  return error;
}

/** A Stripe fake with an already-charged deposit and a programmable off-session charge. */
function fakeStripe(depositIntentId: string, program: Array<"ok" | "decline" | "lost-response" | "needs-action"> = ["ok"]) {
  const deposit: any = {
    id: depositIntentId, status: "succeeded", customer: `cus_${unique}`, payment_method: `pm_${unique}`,
    latest_charge: { id: `ch_${unique}`, payment_method_details: { card: { brand: "visa", last4: "4242" } } },
  };
  const created = new Map<string, any>();
  const calls = { create: [] as Array<{ params: any; options: any }>, capture: 0, refund: [] as any[], cancel: 0 };
  let step = 0;
  return {
    calls,
    created,
    paymentIntents: {
      retrieve: async () => deposit,
      capture: async () => { calls.capture++; return deposit; },
      cancel: async () => { calls.cancel++; return deposit; },
      create: async (params: any, options: any) => {
        calls.create.push({ params, options });
        const key = options.idempotencyKey as string;
        // Stripe returns the first result for a repeated idempotency key.
        if (created.has(key)) return created.get(key);
        const outcome = program[Math.min(step++, program.length - 1)];
        if (outcome === "decline") throw cardDeclined();
        const intent: any = {
          id: `pi_additional_${unique}_${created.size + 1}`, amount: params.amount, status: outcome === "needs-action" ? "requires_action" : "succeeded",
        };
        created.set(key, intent);
        if (outcome === "lost-response") throw connectionError();
        return intent;
      },
    },
    refunds: {
      create: async (params: any) => { calls.refund.push(params); return { id: `re_${unique}_${calls.refund.length}`, status: "succeeded", metadata: params.metadata }; },
      list: async () => ({ data: [] }),
    },
  };
}

async function fixture(opts: { deposit?: number; approved: number; max?: number | null; claimType?: string; consent?: boolean }) {
  const deposit = opts.deposit ?? 100;
  const [request] = await db.insert(itemRequests).values({
    itemId,
    requesterId: borrowerId,
    requestType: "BORROW",
    status: "RETURN_REQUESTED",
    paymentCurrency: "cad",
    trustDepositAmount: deposit.toFixed(2),
    depositStatus: "captured",
    depositPaymentIntentId: `pi_deposit_${unique}_${requestIds.length}`,
    depositMode: "refundable_charge",
    depositCapturedAmount: deposit.toFixed(2),
    depositCapturedAt: new Date(),
    depositCardBrand: "visa",
    depositCardLast4: "4242",
    ...(opts.max === null ? {} : { maxLiabilityAmount: (opts.max ?? 300).toFixed(2), replacementValueAcknowledgedAt: new Date() }),
    ...(opts.consent === false || opts.max === null ? {} : { offSessionConsentAt: new Date() }),
  }).returning();
  requestIds.push(request.id);
  const [claim] = await db.insert(securityClaims).values({
    requestId: request.id, ownerId, borrowerId, claimType: opts.claimType ?? "non_return", status: "APPROVED",
    reason: "Never returned", evidence: ["https://example.invalid/evidence.jpg"], borrowerNotifiedAt: new Date(),
    requestedAmount: opts.approved.toFixed(2), approvedAmount: opts.approved.toFixed(2),
  }).returning();
  return { request, claim };
}

async function state(claimId: number, requestId: number) {
  const [claim] = await db.select().from(securityClaims).where(eq(securityClaims.id, claimId));
  const [request] = await db.select().from(itemRequests).where(eq(itemRequests.id, requestId));
  const [owner] = await db.select({ balance: users.rentalBalance }).from(users).where(eq(users.id, ownerId));
  const [borrower] = await db.select({ restrictedAt: users.borrowingRestrictedAt, reason: users.borrowingRestrictedReason }).from(users).where(eq(users.id, borrowerId));
  const wallet = await db.select().from(walletTransactions).where(and(eq(walletTransactions.requestId, requestId), eq(walletTransactions.userId, ownerId)));
  const notes = await db.select().from(notifications).where(eq(notifications.requestId, requestId));
  return { claim, request, owner, borrower, wallet, notes, walletTotalCents: wallet.reduce((sum, row) => sum + row.amountCents, 0) };
}

before(async () => {
  const inserted = await db.insert(users).values([{ username: `${unique}-owner`, rentalBalance: "0" }, { username: `${unique}-borrower` }]).returning();
  ownerId = inserted[0].id;
  borrowerId = inserted[1].id;
  const [item] = await db.insert(items).values({
    ownerId, name: `${unique}-item`, description: "non-return recovery test", conditionRating: 5, photos: [], shareCoinsReward: "0",
  }).returning();
  itemId = item.id;
});

beforeEach(() => { requestIds.length = 0; });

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
  await db.update(users).set({ rentalBalance: "0", borrowingRestrictedAt: null, borrowingRestrictedReason: null }).where(inArray(users.id, [ownerId, borrowerId]));
});

after(async () => {
  await db.delete(walletTransactions).where(eq(walletTransactions.userId, ownerId));
  await db.delete(items).where(eq(items.id, itemId));
  await db.delete(users).where(inArray(users.id, [ownerId, borrowerId]));
  await pool.end();
});

test("approved = max: the deposit is applied once, the rest of the max is charged off-session to the deposit's card, and the owner gets all of it", async () => {
  const { request, claim } = await fixture({ approved: 300, max: 300 });
  const stripe = fakeStripe(request.depositPaymentIntentId!);
  const result: any = await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(result.done, true);
  assert.equal(result.additionalAmount, 200);
  assert.equal(result.additionalCharge, "charged");

  assert.equal(stripe.calls.capture, 0, "the deposit is never charged again");
  assert.equal(stripe.calls.refund.length, 0, "nothing of the deposit is unused");
  assert.equal(stripe.calls.create.length, 1);
  const { params, options } = stripe.calls.create[0];
  assert.equal(params.amount, 20000, "only the amount above the deposit, never the full max");
  assert.equal(params.off_session, true);
  assert.equal(params.confirm, true);
  assert.equal(params.customer, `cus_${unique}`);
  assert.equal(params.payment_method, `pm_${unique}`);
  assert.equal(options.idempotencyKey, additionalChargeKey(claim.id, 20000, 1));

  const s = await state(claim.id, request.id);
  assert.equal(s.request.depositRetainedAmount, "100.00");
  assert.equal(s.request.depositRefundedAmount, "0.00");
  assert.equal(s.claim.additionalChargeStatus, "CHARGED");
  assert.equal(s.claim.additionalAmount, "200.00");
  assert.ok(s.claim.additionalPaymentIntentId);
  assert.equal(s.claim.settlementStatus, "SETTLED");
  assert.equal(s.walletTotalCents, 30000, "deposit part + extra charge both reach the owner");
  assert.equal(Number(s.owner.balance), 300);
  assert.ok(s.notes.some((n) => n.userId === borrowerId && n.type === "non_return_charge"));
  assert.ok(s.notes.some((n) => n.userId === ownerId && n.type === "non_return_charge_collected"));
});

test("approved between the deposit and the max: only the approved difference is charged, not the max", async () => {
  const { request, claim } = await fixture({ approved: 220, max: 300 });
  const stripe = fakeStripe(request.depositPaymentIntentId!);
  await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(stripe.calls.create.length, 1);
  assert.equal(stripe.calls.create[0].params.amount, 12000);
  const s = await state(claim.id, request.id);
  assert.equal(s.claim.additionalAmount, "120.00");
  assert.equal(s.walletTotalCents, 22000);
});

test("approved below the deposit: the unused deposit is refunded and the card is never charged again", async () => {
  const { request, claim } = await fixture({ approved: 40, max: 300 });
  const stripe = fakeStripe(request.depositPaymentIntentId!);
  const result: any = await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(result.additionalAmount, 0);
  assert.equal(stripe.calls.create.length, 0, "no extra charge");
  assert.equal(stripe.calls.refund.length, 1);
  assert.equal(stripe.calls.refund[0].amount, 6000);
  const s = await state(claim.id, request.id);
  assert.equal(s.request.depositRetainedAmount, "40.00");
  assert.equal(s.request.depositRefundedAmount, "60.00");
  assert.equal(s.claim.additionalChargeStatus, null);
  assert.equal(s.walletTotalCents, 4000);
});

test("approved above the max cannot be settled: nothing is retained or charged beyond what the borrower acknowledged", async () => {
  const { request, claim } = await fixture({ approved: 500, max: 300 });
  const stripe = fakeStripe(request.depositPaymentIntentId!);
  await assert.rejects(() => settleApprovedClaim(claim.id, stripe as any), /does not meet settlement requirements/);
  assert.equal(stripe.calls.create.length, 0);
  assert.equal(stripe.calls.refund.length, 0);
  const s = await state(claim.id, request.id);
  assert.equal(s.request.depositRetainedAmount, null);
  assert.equal(s.walletTotalCents, 0);
});

test("a damage claim above the deposit cannot settle even when a maximum was acknowledged", async () => {
  const { request, claim } = await fixture({ approved: 250, max: 300, claimType: "damage" });
  const stripe = fakeStripe(request.depositPaymentIntentId!);
  await assert.rejects(() => settleApprovedClaim(claim.id, stripe as any), /does not meet settlement requirements/);
  assert.equal(stripe.calls.create.length, 0);
});

test("a request with no recorded maximum treats the deposit as the ceiling", async () => {
  const { request, claim } = await fixture({ approved: 250, max: null });
  const stripe = fakeStripe(request.depositPaymentIntentId!);
  await assert.rejects(() => settleApprovedClaim(claim.id, stripe as any), /does not meet settlement requirements/);
  assert.equal(stripe.calls.create.length, 0);
});

test("failed charge: the deposit part is still paid out, both sides are told, and it is retried on a schedule", async () => {
  const { request, claim } = await fixture({ approved: 300, max: 300 });
  const stripe = fakeStripe(request.depositPaymentIntentId!, ["decline"]);
  const t0 = new Date();
  const result: any = await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(result.done, true, "the deposit settlement is not undone by a failed extra charge");
  assert.equal(result.additionalCharge, "failed");

  let s = await state(claim.id, request.id);
  assert.equal(s.claim.status, "SETTLED");
  assert.equal(s.request.depositRetainedAmount, "100.00");
  assert.equal(s.walletTotalCents, 10000, "owner already has the deposit portion");
  assert.equal(s.claim.additionalChargeStatus, "FAILED");
  assert.equal(s.claim.additionalChargeAttempts, 1);
  assert.ok(s.claim.additionalChargeNextAttemptAt && s.claim.additionalChargeNextAttemptAt.getTime() > t0.getTime());
  assert.ok(s.notes.some((n) => n.userId === borrowerId && n.type === "non_return_charge_failed"));
  assert.ok(s.notes.some((n) => n.userId === ownerId && n.type === "non_return_charge_failed_owner"));
  assert.equal(s.borrower.restrictedAt, null, "not restricted after the first failure");

  // Not due yet: the sweep leaves it alone.
  const early = await retryAdditionalCharges(stripe as any, new Date(t0.getTime() + 60_000), { onlyClaimIds: [claim.id] });
  assert.equal(early.checked, 0);
  assert.equal(stripe.calls.create.length, 1);

  // Each definitive attempt uses its own key, so a decline is never replayed by Stripe.
  let when = new Date(t0.getTime() + ADDITIONAL_CHARGE_RETRY_DELAYS_MS[0] + 1000);
  const second = await retryAdditionalCharges(stripe as any, when, { onlyClaimIds: [claim.id] });
  assert.deepEqual({ checked: second.checked, failed: second.failed }, { checked: 1, failed: 1 });
  assert.equal(stripe.calls.create[1].options.idempotencyKey, additionalChargeKey(claim.id, 20000, 2));
  s = await state(claim.id, request.id);
  assert.equal(s.claim.additionalChargeAttempts, 2);
  assert.equal(s.borrower.restrictedAt, null);

  // The last allowed attempt gives up: the claim goes to manual review, the borrower is restricted, the deposit part stays paid.
  when = new Date(when.getTime() + ADDITIONAL_CHARGE_RETRY_DELAYS_MS[1] + 1000);
  await retryAdditionalCharges(stripe as any, when, { onlyClaimIds: [claim.id] });
  assert.equal(stripe.calls.create.length, ADDITIONAL_CHARGE_MAX_ATTEMPTS);
  s = await state(claim.id, request.id);
  assert.equal(s.claim.additionalChargeStatus, "EXHAUSTED");
  assert.equal(s.claim.settlementStatus, "MANUAL_REVIEW");
  assert.equal(s.claim.manualReviewReason, BORROWING_RESTRICTED_REASON);
  assert.ok(s.borrower.restrictedAt, "borrower can no longer send borrow or rent requests");
  assert.equal(s.borrower.reason, BORROWING_RESTRICTED_REASON);
  assert.ok(s.notes.some((n) => n.userId === borrowerId && n.type === "borrowing_restricted"));
  assert.equal(s.walletTotalCents, 10000, "still only the deposit part");

  // Nothing more is attempted once exhausted.
  const after = await retryAdditionalCharges(stripe as any, new Date(when.getTime() + 30 * 86_400_000), { onlyClaimIds: [claim.id] });
  assert.equal(after.checked, 0);
  assert.equal(stripe.calls.create.length, ADDITIONAL_CHARGE_MAX_ATTEMPTS);
});

test("failed charge that succeeds on retry credits the owner once and leaves the borrower unrestricted", async () => {
  const { request, claim } = await fixture({ approved: 300, max: 300 });
  const stripe = fakeStripe(request.depositPaymentIntentId!, ["decline", "ok"]);
  const t0 = new Date();
  await settleApprovedClaim(claim.id, stripe as any);
  const when = new Date(t0.getTime() + ADDITIONAL_CHARGE_RETRY_DELAYS_MS[0] + 1000);
  const retry = await retryAdditionalCharges(stripe as any, when, { onlyClaimIds: [claim.id] });
  assert.equal(retry.charged, 1);
  const s = await state(claim.id, request.id);
  assert.equal(s.claim.additionalChargeStatus, "CHARGED");
  assert.equal(s.walletTotalCents, 30000);
  assert.equal(s.borrower.restrictedAt, null);
});

test("an extra charge that needs the cardholder (requires_action) counts as a failed attempt, not a charge", async () => {
  const { request, claim } = await fixture({ approved: 300, max: 300 });
  const stripe = fakeStripe(request.depositPaymentIntentId!, ["needs-action"]);
  await settleApprovedClaim(claim.id, stripe as any);
  const s = await state(claim.id, request.id);
  assert.equal(s.claim.additionalChargeStatus, "FAILED");
  assert.equal(s.walletTotalCents, 10000);
  assert.equal(stripe.calls.cancel, 1, "the unfinished PaymentIntent is cancelled");
});

test("no double charge: an unconfirmed attempt is retried with the SAME key, and repeat settlement or sweeps never charge again", async () => {
  const { request, claim } = await fixture({ approved: 300, max: 300 });
  const stripe = fakeStripe(request.depositPaymentIntentId!, ["lost-response"]);
  const t0 = new Date();
  const first: any = await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(first.additionalCharge, "indeterminate");
  let s = await state(claim.id, request.id);
  assert.equal(s.claim.additionalChargeStatus, "INDETERMINATE");
  assert.equal(s.claim.additionalChargeAttempts, 0, "an unconfirmed attempt is not counted as a failure");
  assert.equal(s.walletTotalCents, 10000);

  const when = new Date(t0.getTime() + 20 * 60_000);
  const retried = await retryAdditionalCharges(stripe as any, when, { onlyClaimIds: [claim.id] });
  assert.equal(retried.charged, 1);
  assert.equal(stripe.calls.create.length, 2);
  assert.equal(stripe.calls.create[0].options.idempotencyKey, stripe.calls.create[1].options.idempotencyKey);
  assert.equal(stripe.created.size, 1, "Stripe made exactly one charge");

  // Settling again, sweeping again and charging again are all no-ops.
  await settleApprovedClaim(claim.id, stripe as any);
  await retryAdditionalCharges(stripe as any, new Date(when.getTime() + 86_400_000), { onlyClaimIds: [claim.id] });
  const direct = await chargeAdditionalForClaim(claim.id, stripe as any, new Date(when.getTime() + 86_400_000));
  assert.deepEqual(direct, { status: "charged", amount: 200, alreadyCharged: true });
  assert.equal(stripe.calls.create.length, 2);
  s = await state(claim.id, request.id);
  assert.equal(s.claim.additionalChargeStatus, "CHARGED");
  assert.equal(s.wallet.filter((w) => w.idempotencyKey.startsWith("claim-additional-award-")).length, 1);
  assert.equal(s.walletTotalCents, 30000, "the owner is credited exactly once");
});

test("a request without the borrower's off-session consent is never charged beyond the deposit", async () => {
  const { request, claim } = await fixture({ approved: 300, max: 300, consent: false });
  const stripe = fakeStripe(request.depositPaymentIntentId!);
  await settleApprovedClaim(claim.id, stripe as any);
  assert.equal(stripe.calls.create.length, 0);
  const s = await state(claim.id, request.id);
  assert.equal(s.claim.additionalChargeStatus, "EXHAUSTED");
  assert.equal(s.claim.settlementStatus, "MANUAL_REVIEW");
  assert.equal(s.claim.manualReviewReason, "NO_OFF_SESSION_CONSENT");
  assert.equal(s.borrower.restrictedAt, null, "the borrower agreed to nothing, so they are not restricted");
  assert.equal(s.walletTotalCents, 10000);
});
