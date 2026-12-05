import { releaseItemAfterClaimClosed } from "./item-claim-availability";
import { depositRefundAmount } from "./deposit-charge";

/** `{ amount }` when a refund names an amount (a charge that included a processing fee refunds the deposit only), otherwise nothing: refund it all. */
const refundOnly = (amount: number | undefined) => (amount ? { amount } : {});
import Stripe from "stripe";
import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db, depositSettlementOperations, itemRequests, items, messages, notifications, requestLifecycleEvents, securityClaims, users, PLATFORM_CURRENCY } from "@workspace/db";
import { OVERDUE_POLICY } from "./overdue-policy";
import { recordCurrency } from "./payment-currency";
import { payDebtsFromCredit } from "./wallet-chargebacks";
import { claimAwardKey, recordWalletEntry, toCents } from "./wallet-ledger";
import { stripeOutcomeIsIndeterminate } from "./stripe-outcome";
import { claimDepositTerminalAction, getPaymentIntentCaptureBefore, releaseDepositTerminalClaim, resolveClaimedDepositIntents } from "./deposit-renewal-service";
import { noteDepositUncollectible } from "./platform-disputes";
import { computeRecovery, isNonReturnClaimType, settleAdditionalForClaim } from "./non-return-recovery";
import {
  HOLD_EXPIRED_BODY,
  HOLD_EXPIRED_TITLE,
  claimOpenedChat,
  claimOpenedOwner,
  claimResolvedStamp,
  depositChargedBorrower,
  depositKindOf,
  rejectedHoldReleasedBorrower,
  rejectedHoldReleasedOwner,
  resolutionBorrower,
  resolutionOwner,
} from "./deposit-copy";

/** The money has moved but the owner's share could not go to the wallet, so an admin pays it out by hand. */
export const AWARD_PAYOUT_MANUAL_REASON = "AWARD_PAYOUT_MANUAL";

export type ClaimStripeClient = Pick<Stripe, "paymentIntents" | "refunds">;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** manual_review_reason of a claim flagged because its deposit capture failed; the only flag a later successful capture clears. */
const CAPTURE_FAILED_REASON = "CAPTURE_FAILED";
export const ACTIVE_CLAIM_STATUSES = ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"];
/** Deposit states from which a claim may charge (or record the charge of) the deposit. */
const SECURED_DEPOSIT_STATUSES = ["authorized", "held", "disputed", "SECURED_REFUNDABLE", "secured_refundable"];

/** True once the deposit has really been charged (captured, or a refundable charge); false for a hold that was only authorized. */
const depositWasCharged = (request: { depositCapturedAt?: Date | null; depositMode?: string | null }) =>
  !!request.depositCapturedAt || request.depositMode === "refundable_charge";

const isSimulatedIntent = (id?: string | null) => !!id && id.startsWith("simulated-");
const cents = (amount: number) => Math.round(amount * 100);
const dollars = (value: number) => Math.round(value * 100) / 100;

async function event(requestId: number, eventType: string, key: string, details: Record<string, unknown> = {}, actorId?: number) {
  await db.insert(requestLifecycleEvents).values({ requestId, eventType, idempotencyKey: key, details, actorId: actorId ?? null }).onConflictDoNothing();
}

function safeOperationError(error: unknown) {
  const message = error instanceof Error ? error.message : "Stripe operation failed";
  return message.replace(/(?:card|payment)[ _-]?(?:number|method)\\s*[:=]\\s*\\S+/gi, "[redacted]").slice(0, 500);
}

function chargeIdOf(intent: any): string | null {
  const charge = intent?.latest_charge;
  return typeof charge === "string" ? charge : charge?.id || null;
}

function cardOf(intent: any): { brand: string | null; last4: string | null } {
  const charge = intent?.latest_charge && typeof intent.latest_charge !== "string" ? intent.latest_charge : null;
  const card = charge?.payment_method_details?.card;
  return { brand: card?.brand ?? null, last4: card?.last4 ?? null };
}

/** Separate read (never an expansion on the capture call) so card details cannot fail a capture. */
async function readCardDetails(stripe: ClaimStripeClient, paymentIntentId: string, fallback: any) {
  const known = cardOf(fallback);
  if (known.last4) return known;
  try {
    const intent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ["latest_charge"] } as any);
    return cardOf(intent);
  } catch {
    return known;
  }
}

async function itemNameFor(tx: Tx, itemId: number | null): Promise<string> {
  if (!itemId) return "your item";
  const [row] = await tx.select({ name: items.name }).from(items).where(eq(items.id, itemId)).limit(1);
  return row?.name || "your item";
}

async function insertClaimChatEvent(
  tx: Tx,
  claim: { ownerId: number; borrowerId: number },
  requestId: number,
  content: string,
  metadata: Record<string, unknown>,
) {
  await tx.insert(messages).values({
    senderId: claim.ownerId, receiverId: claim.borrowerId, requestId,
    content, messageType: "event", metadata,
  });
}

export type EnsureCaptureResult =
  | { status: "captured"; alreadyCaptured: boolean; chargedAmount: number | null; cardLast4: string | null; cardBrand: string | null }
  | { status: "pending"; reason: string; indeterminate: boolean };

function capturedResult(request: { depositCapturedAmount: string | null; depositCardLast4: string | null; depositCardBrand: string | null }, alreadyCaptured: boolean): EnsureCaptureResult {
  return {
    status: "captured", alreadyCaptured,
    chargedAmount: request.depositCapturedAmount === null ? null : Number(request.depositCapturedAmount),
    cardLast4: request.depositCardLast4, cardBrand: request.depositCardBrand,
  };
}

/**
 * Records a completed capture exactly once: ledger -> SETTLED, request ->
 * 'captured', fence cleared, borrower/owner notifications and the chat stamp.
 * Callers must own the request's "capture" fence token.
 */
async function finalizeClaimCapture(args: {
  requestId: number; claimId: number; fenceToken: string; operationId: number; operationKey: string;
  deposit: number; captureId: string | null; card: { brand: string | null; last4: string | null };
}) {
  const { requestId, claimId, fenceToken, operationId, operationKey, deposit, captureId, card } = args;
  const finalized = await db.transaction(async tx => {
    const completedAt = new Date();
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${requestId} FOR UPDATE`);
    await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${claimId} FOR UPDATE`);
    const [owned] = await tx.select().from(itemRequests).where(and(
      eq(itemRequests.id, requestId), eq(itemRequests.depositOperationToken, fenceToken), eq(itemRequests.depositOperationType, "capture"),
    )).limit(1);
    if (!owned) throw new Error("Deposit operation fence was superseded");
    const [claim] = await tx.select().from(securityClaims).where(eq(securityClaims.id, claimId)).limit(1);
    if (!claim) throw new Error("Claim not found");
    const [settledOperation] = await tx.update(depositSettlementOperations).set({
      status: "SETTLED", stripeCaptureId: captureId, completedAt, error: null,
    }).where(and(
      eq(depositSettlementOperations.id, operationId),
      eq(depositSettlementOperations.operationKey, operationKey),
      inArray(depositSettlementOperations.status, ["PROCESSING", "INDETERMINATE"]),
    )).returning({ id: depositSettlementOperations.id });
    if (!settledOperation) throw new Error("Capture ledger finalization was superseded");
    await tx.update(itemRequests).set({
      depositStatus: "captured", depositCapturedAmount: deposit.toFixed(2), depositCapturedAt: completedAt,
      depositCardBrand: card.brand, depositCardLast4: card.last4,
      // A captured deposit is no longer constrained by the authorization window.
      claimDecisionDeadlineAt: null, settlementStartDeadlineAt: null,
      depositRenewalStatus: null, depositOperationToken: null, depositOperationType: null,
    }).where(and(eq(itemRequests.id, requestId), eq(itemRequests.depositOperationToken, fenceToken)));
    // The charge went through after all: clear a manual-review flag raised by an earlier failed capture, so the
    // approved claim can still settle. A flag raised for another reason (expired hold, missing requester) stays.
    await tx.update(securityClaims).set({ settlementStatus: "PENDING", manualReviewReason: null, updatedAt: completedAt })
      .where(and(eq(securityClaims.id, claimId), eq(securityClaims.settlementStatus, "MANUAL_REVIEW"), eq(securityClaims.manualReviewReason, CAPTURE_FAILED_REASON)));
    const itemName = await itemNameFor(tx, owned.itemId);
    const borrowerCopy = depositChargedBorrower(deposit, itemName, owned.depositMode === "refundable_charge", depositKindOf(owned.requestType));
    const ownerCopy = claimOpenedOwner(deposit, itemName, owned.depositMode === "refundable_charge", depositKindOf(owned.requestType));
    await tx.insert(notifications).values([
      { userId: claim.borrowerId, requestId, itemId: owned.itemId, ...borrowerCopy },
      { userId: claim.ownerId, requestId, itemId: owned.itemId, ...ownerCopy },
    ]);
    await insertClaimChatEvent(tx, claim, requestId, claimOpenedChat(deposit, owned.depositMode === "refundable_charge"), {
      eventType: "claim_opened", claimId, depositMode: owned.depositMode, amount: deposit, cardLast4: card.last4, cardBrand: card.brand, itemTitle: itemName,
    });
    return true;
  });
  if (finalized) await event(requestId, "DEPOSIT_CAPTURED_FOR_CLAIM", operationKey, { claimId, amount: deposit });
  return finalized;
}

/**
 * Opening a claim is the ONLY thing that turns a temporary hold into a charge.
 * Captures the FULL deposit (authorization mode) under the request terminal
 * fence and the settlement ledger (`claim-capture-{claimId}`). Idempotent;
 * an indeterminate Stripe outcome keeps the fence and is retried through
 * reconcileClaimCaptureOperation with the original idempotency key. Never
 * holds a DB transaction open across a Stripe call.
 *
 * It never throws for payment problems: the claim stays open and the result is
 * `pending` so the caller (and later the admin settle/decision path) can retry.
 */
export async function ensureClaimDepositCaptured(
  claimId: number,
  stripe: ClaimStripeClient,
  hooks: { beforeCapture?: () => Promise<void> } = {},
): Promise<EnsureCaptureResult> {
  const [identity] = await db.select({ requestId: securityClaims.requestId, status: securityClaims.status })
    .from(securityClaims).where(eq(securityClaims.id, claimId)).limit(1);
  if (!identity) throw new Error("Claim not found");
  const key = `claim-capture-${claimId}`;
  const [current] = await db.select().from(itemRequests).where(eq(itemRequests.id, identity.requestId)).limit(1);
  if (!current) throw new Error("Request not found");
  if (current.depositStatus === "captured" && current.depositCapturedAt) return capturedResult(current, true);
  if (["released", "settled"].includes(current.depositStatus || "")) {
    return { status: "pending", reason: "The deposit is no longer available to charge", indeterminate: false };
  }
  const [priorOperation] = await db.select().from(depositSettlementOperations).where(eq(depositSettlementOperations.operationKey, key)).limit(1);
  if (priorOperation && ["INDETERMINATE", "PROCESSING"].includes(priorOperation.status) && current.depositOperationType === "capture" && current.depositOperationToken) {
    return reconcileClaimCaptureOperation(priorOperation.id, stripe);
  }
  const terminal = await claimDepositTerminalAction(identity.requestId, "capture", new Date());
  if (terminal.status !== "claimed") return { status: "pending", reason: terminal.reason, indeterminate: false };
  let operation: typeof depositSettlementOperations.$inferSelect | undefined;
  let financialCallInvoked = false;
  let result: EnsureCaptureResult = { status: "pending", reason: "Deposit charge did not complete", indeterminate: false };
  try {
    const preflight = await db.transaction(async tx => {
      await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${identity.requestId} FOR UPDATE`);
      await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${claimId} FOR UPDATE`);
      const [request] = await tx.select().from(itemRequests).where(eq(itemRequests.id, identity.requestId)).limit(1);
      const [claim] = await tx.select().from(securityClaims).where(eq(securityClaims.id, claimId)).limit(1);
      if (!request || request.depositOperationToken !== terminal.operationToken || request.depositOperationType !== "capture") throw new Error("Deposit operation fence was superseded");
      if (!claim || !ACTIVE_CLAIM_STATUSES.includes(claim.status)) throw new Error("Claim is no longer open");
      if (!SECURED_DEPOSIT_STATUSES.includes(request.depositStatus || "") || !request.depositPaymentIntentId) throw new Error("Deposit is no longer available to charge");
      const deposit = Number(request.trustDepositAmount || 0);
      if (!(deposit > 0)) throw new Error("Deposit amount is not available");
      const [existing] = await tx.select().from(depositSettlementOperations).where(eq(depositSettlementOperations.operationKey, key)).limit(1);
      const [op] = existing ? [existing] : await tx.insert(depositSettlementOperations).values({
        claimId, requestId: request.id, operationKey: key, approvedAmount: deposit.toFixed(2),
        stripePaymentIntentId: request.depositPaymentIntentId,
      }).returning();
      if (existing && !["INDETERMINATE", "PROCESSING"].includes(existing.status)) {
        await tx.update(depositSettlementOperations).set({ status: "PENDING", error: null }).where(eq(depositSettlementOperations.id, existing.id));
      }
      return { request, deposit, operation: op };
    });
    operation = preflight.operation;
    const { request, deposit } = preflight;
    const [started] = await db.update(depositSettlementOperations).set({ status: "PROCESSING", error: null }).where(and(
      eq(depositSettlementOperations.id, operation.id),
      eq(depositSettlementOperations.operationKey, key),
      inArray(depositSettlementOperations.status, ["PENDING", "FAILED", "INDETERMINATE", "PROCESSING"]),
    )).returning({ id: depositSettlementOperations.id });
    if (!started) throw new Error("Capture ledger operation could not enter processing");

    let captureId: string | null = null;
    let card = { brand: null as string | null, last4: null as string | null };
    if (!isSimulatedIntent(request.depositPaymentIntentId)) {
      const intent = await stripe.paymentIntents.retrieve(request.depositPaymentIntentId!, { expand: ["latest_charge"] } as any);
      if (request.depositMode === "authorization") {
        if (intent.status === "succeeded") {
          // A previous response may have been lost after Stripe captured: record, never recapture.
          captureId = chargeIdOf(intent);
        } else if (intent.status === "requires_capture") {
          const captureBefore = getPaymentIntentCaptureBefore(intent);
          if (captureBefore && captureBefore <= new Date()) {
            await db.transaction(async tx => {
              await tx.update(itemRequests).set({ depositStatus: "EXPIRED_UNSECURED" })
                .where(and(eq(itemRequests.id, request.id), eq(itemRequests.depositOperationToken, terminal.operationToken)));
              await tx.update(securityClaims).set({ settlementStatus: "MANUAL_REVIEW", manualReviewReason: "HOLD_EXPIRED", updatedAt: new Date() })
                .where(and(eq(securityClaims.id, claimId), inArray(securityClaims.status, ACTIVE_CLAIM_STATUSES)));
              await noteDepositUncollectible(request.id, tx);
            });
            throw new Error("The temporary hold expired before it could be charged; manual payment review required");
          }
          if (hooks.beforeCapture) await hooks.beforeCapture();
          financialCallInvoked = true;
          // Full capture. The key is deterministic so a retry can never charge twice.
          const captured = await stripe.paymentIntents.capture(intent.id, {}, { idempotencyKey: `${key}-capture`, maxNetworkRetries: 0 });
          captureId = chargeIdOf(captured) || chargeIdOf(intent);
        } else throw new Error(`Deposit hold is not capturable (${intent.status})`);
      } else if (request.depositMode === "refundable_charge") {
        // Already a real charge after explicit consent: nothing to capture.
        if (intent.status !== "succeeded") throw new Error(`Refundable deposit is not charged (${intent.status})`);
        captureId = chargeIdOf(intent);
      } else throw new Error("Unsupported deposit mechanism; manual review required");
      card = await readCardDetails(stripe, intent.id, intent);
    }
    await finalizeClaimCapture({
      requestId: request.id, claimId, fenceToken: terminal.operationToken, operationId: operation.id,
      operationKey: key, deposit, captureId, card,
    });
    const [done] = await db.select().from(itemRequests).where(eq(itemRequests.id, request.id)).limit(1);
    result = capturedResult(done!, false);
    return result;
  } catch (error) {
    const uncertain = financialCallInvoked && stripeOutcomeIsIndeterminate(error);
    // Flag first: a failure while writing the ledger below must not skip the manual-review flag.
    await flagCaptureFailure(claimId, identity.requestId, error, uncertain);
    if (operation) {
      await db.update(depositSettlementOperations).set({
        status: uncertain ? "INDETERMINATE" : "FAILED",
        error: `${uncertain ? "indeterminate" : "definitive"}: ${safeOperationError(error)}`,
      }).where(and(eq(depositSettlementOperations.id, operation.id), ne(depositSettlementOperations.status, "SETTLED")));
    }
    result = { status: "pending", reason: safeOperationError(error), indeterminate: uncertain };
    return result;
  } finally {
    const [current] = operation ? await db.select({ status: depositSettlementOperations.status }).from(depositSettlementOperations).where(eq(depositSettlementOperations.id, operation.id)).limit(1) : [];
    // A definitively failed (or never-started) attempt releases the fence so a
    // deterministic retry is possible. Indeterminate/in-flight keeps it.
    if (!current || !["SETTLED", "INDETERMINATE", "PROCESSING"].includes(current.status)) {
      await releaseDepositTerminalClaim(terminal);
    }
  }
}

/**
 * A deposit capture that did not complete is never silent: it is logged and the claim is flagged for manual
 * review, so an admin sees it in the claim queue. A later capture that succeeds clears the flag again
 * (see finalizeClaimCapture). This runs inside failure handlers, so it must never throw.
 */
async function flagCaptureFailure(claimId: number, requestId: number, error: unknown, indeterminate: boolean) {
  try {
    console.error(`[claims] deposit capture ${indeterminate ? "indeterminate" : "failed"} for claim ${claimId} (request ${requestId}): ${safeOperationError(error)}`);
    // An existing flag keeps its own reason (the expired-hold branch flags the claim and then throws into here).
    await db.update(securityClaims).set({ settlementStatus: "MANUAL_REVIEW", manualReviewReason: CAPTURE_FAILED_REASON, updatedAt: new Date() })
      .where(and(eq(securityClaims.id, claimId), ne(securityClaims.settlementStatus, "MANUAL_REVIEW"), inArray(securityClaims.status, ACTIVE_CLAIM_STATUSES)));
  } catch (flagError) {
    try { console.error(`[claims] could not flag claim ${claimId} for manual review:`, flagError); } catch { /* nothing left to do */ }
  }
}

export type DisputeReleaseResult =
  | { ok: true }
  | { ok: false; indeterminate: boolean; reason: string };

/**
 * Releases the deposit of a legacy DISPUTED request back to the borrower. The Stripe cancel/refund key is
 * deterministic, so a retry replays instead of acting twice. On any failure the terminal fence is released
 * (the request stays retryable), the failure is logged, and the request's active claims are flagged for
 * manual review. This runs inside a failure handler, so the cleanup steps can never throw.
 */
export async function releaseDisputedDepositToBorrower(
  terminalClaim: Parameters<typeof resolveClaimedDepositIntents>[0],
  stripe: Parameters<typeof resolveClaimedDepositIntents>[1],
): Promise<DisputeReleaseResult> {
  const requestId = terminalClaim.request.id;
  try {
    await resolveClaimedDepositIntents(terminalClaim, stripe, "cancel", {
      cancelIdempotencyKey: paymentIntentId => `dispute-release-${requestId}-${paymentIntentId}`,
    });
    return { ok: true };
  } catch (error) {
    const indeterminate = stripeOutcomeIsIndeterminate(error);
    const reason = safeOperationError(error);
    try { console.error(`[claims] dispute deposit release ${indeterminate ? "indeterminate" : "failed"} for request ${requestId}: ${reason}`); } catch { /* nothing left to do */ }
    try { await releaseDepositTerminalClaim(terminalClaim); }
    catch (fenceError) { try { console.error(`[claims] could not release the deposit fence for request ${requestId}:`, fenceError); } catch { /* nothing left to do */ } }
    try {
      await db.update(securityClaims).set({ settlementStatus: "MANUAL_REVIEW", manualReviewReason: "RELEASE_FAILED", updatedAt: new Date() })
        .where(and(eq(securityClaims.requestId, requestId), ne(securityClaims.settlementStatus, "MANUAL_REVIEW"), inArray(securityClaims.status, ACTIVE_CLAIM_STATUSES)));
    } catch (flagError) { try { console.error(`[claims] could not flag request ${requestId} for manual review:`, flagError); } catch { /* nothing left to do */ } }
    return { ok: false, indeterminate, reason };
  }
}

/**
 * Completes a legacy dispute release: moves the request to COMPLETED / released under the terminal fence and, in
 * the same transaction, closes every open claim on it as rejected (not upheld, nothing captured, nothing left to
 * settle). Closed claims are outside ACTIVE_CLAIM_STATUSES, so the deadline sweep, capture and settlement can never
 * act on them. Returns false, changing nothing, when the fence was superseded.
 */
export async function finalizeDisputeReleaseToBorrower(
  terminalClaim: Parameters<typeof resolveClaimedDepositIntents>[0],
  adminId: number | null,
  now = new Date(),
): Promise<boolean> {
  const { request } = terminalClaim;
  return db.transaction(async tx => {
    const [finalized] = await tx.update(itemRequests).set({
      status: "COMPLETED", depositStatus: "released", depositReleasedAt: now,
      depositPreviousPaymentIntentId: null, depositRenewalStatus: null, depositOperationToken: null, depositOperationType: null,
    }).where(and(
      eq(itemRequests.id, request.id),
      eq(itemRequests.depositRenewalStatus, "terminal_action"),
      eq(itemRequests.depositOperationToken, terminalClaim.operationToken),
      request.depositPaymentIntentId ? eq(itemRequests.depositPaymentIntentId, request.depositPaymentIntentId) : isNull(itemRequests.depositPaymentIntentId),
    )).returning({ id: itemRequests.id });
    if (!finalized) return false;
    const closed = await tx.update(securityClaims).set({
      status: "REJECTED", settlementStatus: "SETTLED", manualReviewReason: null, approvedAmount: "0.00",
      decisionReason: "Dispute closed by an admin: the deposit was released to the borrower and no claim was upheld.",
      decidedBy: adminId, decidedAt: now, updatedAt: now,
    }).where(and(eq(securityClaims.requestId, request.id), inArray(securityClaims.status, ACTIVE_CLAIM_STATUSES)))
      .returning({ id: securityClaims.id, ownerId: securityClaims.ownerId, borrowerId: securityClaims.borrowerId });
    const amount = Number(request.depositCapturedAmount ?? request.trustDepositAmount ?? 0);
    const stamp = claimResolvedStamp({ refunded: amount, awarded: 0, captured: depositWasCharged(request) });
    if (closed.length > 0) await releaseItemAfterClaimClosed(tx, request.id);
    for (const claim of closed) {
      await insertClaimChatEvent(tx, claim, request.id, stamp.content, {
        ...stamp.metadata, claimId: claim.id, cardLast4: request.depositCardLast4, depositMode: request.depositMode,
      });
    }
    return true;
  });
}

/** Resolves an INDETERMINATE/PROCESSING capture using the ledger's original idempotency key. */
export async function reconcileClaimCaptureOperation(operationId: number, stripe: ClaimStripeClient): Promise<EnsureCaptureResult> {
  const snapshot = await db.transaction(async tx => {
    await tx.execute(sql`SELECT 1 FROM ${depositSettlementOperations} WHERE ${depositSettlementOperations.id} = ${operationId} FOR UPDATE`);
    const [operation] = await tx.select().from(depositSettlementOperations).where(eq(depositSettlementOperations.id, operationId)).limit(1);
    if (!operation?.claimId) throw new Error("Capture operation not found");
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${operation.requestId} FOR UPDATE`);
    const [request] = await tx.select().from(itemRequests).where(eq(itemRequests.id, operation.requestId)).limit(1);
    if (!request) throw new Error("Request not found");
    if (operation.status === "SETTLED") return { settled: true as const, request };
    if (request.depositOperationType !== "capture" || !request.depositOperationToken) throw new Error("Capture fence is not active");
    return { settled: false as const, operation, request, fenceToken: request.depositOperationToken };
  });
  if (snapshot.settled) return capturedResult(snapshot.request, true);
  const { operation, request, fenceToken } = snapshot;
  const fail = async (error: unknown): Promise<EnsureCaptureResult> => {
    await db.update(depositSettlementOperations).set({ status: "FAILED", error: `definitive: ${safeOperationError(error)}` })
      .where(and(eq(depositSettlementOperations.id, operationId), ne(depositSettlementOperations.status, "SETTLED")));
    await releaseDepositFenceIfOwned(request.id, fenceToken);
    await flagCaptureFailure(operation.claimId!, request.id, error, false);
    return { status: "pending", reason: safeOperationError(error), indeterminate: false };
  };
  let captureId: string | null = null;
  let card = { brand: null as string | null, last4: null as string | null };
  if (!isSimulatedIntent(request.depositPaymentIntentId)) {
    const intent = await stripe.paymentIntents.retrieve(request.depositPaymentIntentId!, { expand: ["latest_charge"] } as any);
    if (request.depositMode === "refundable_charge") {
      if (intent.status !== "succeeded") return { status: "pending", reason: `Refundable deposit is not charged (${intent.status})`, indeterminate: true };
      captureId = chargeIdOf(intent);
    } else if (intent.status === "succeeded") {
      captureId = chargeIdOf(intent);
    } else if (intent.status === "requires_capture") {
      if (operation.status !== "INDETERMINATE") return { status: "pending", reason: "Capture is still processing", indeterminate: true };
      try {
        const captured = await stripe.paymentIntents.capture(intent.id, {}, { idempotencyKey: `${operation.operationKey}-capture`, maxNetworkRetries: 0 });
        captureId = chargeIdOf(captured) || chargeIdOf(intent);
      } catch (error) {
        if (stripeOutcomeIsIndeterminate(error)) {
          await flagCaptureFailure(operation.claimId!, request.id, error, true);
          return { status: "pending", reason: safeOperationError(error), indeterminate: true };
        }
        return fail(error);
      }
    } else {
      return fail(new Error(`Deposit hold is not capturable (${intent.status})`));
    }
    card = await readCardDetails(stripe, intent.id, intent);
  }
  await finalizeClaimCapture({
    requestId: request.id, claimId: operation.claimId!, fenceToken, operationId, operationKey: operation.operationKey,
    deposit: Number(request.trustDepositAmount || 0), captureId, card,
  });
  const [done] = await db.select().from(itemRequests).where(eq(itemRequests.id, request.id)).limit(1);
  return capturedResult(done!, false);
}

/**
 * Resolves an approved claim. The deposit was already charged when the claim
 * was opened (ensured idempotently first), so settlement REFUNDS
 * (deposit - approvedAmount) and retains approvedAmount. Locks the claim and
 * request before any Stripe side effect.
 */
export async function settleApprovedClaim(
  claimId: number,
  stripe: ClaimStripeClient,
  _startedAt = new Date(),
  hooks: { beforeRefund?: () => Promise<void> } = {},
) {
  const [identity] = await db.select({ requestId: securityClaims.requestId, status: securityClaims.status, settlementStatus: securityClaims.settlementStatus })
    .from(securityClaims).where(eq(securityClaims.id, claimId)).limit(1);
  if (!identity) throw new Error("Claim not found");
  if (identity.settlementStatus === "SETTLED") return { done: true as const };
  // The charge must exist before anything is refunded or retained.
  const ensured = await ensureClaimDepositCaptured(claimId, stripe);
  if (ensured.status !== "captured") throw new Error(`The security deposit has not been charged yet: ${ensured.reason}`);
  // Fence first. Reconciliation and return release inspect this same durable
  // request-level ownership token.
  const terminal = await claimDepositTerminalAction(identity.requestId, "capture", new Date());
  if (terminal.status !== "claimed") throw new Error(terminal.reason);
  let operation: typeof depositSettlementOperations.$inferSelect | undefined;
  let financialCallInvoked = false;
  try {
    const preflight = await db.transaction(async tx => {
      await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${identity.requestId} FOR UPDATE`);
      await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${claimId} FOR UPDATE`);
      const [request] = await tx.select().from(itemRequests).where(eq(itemRequests.id, identity.requestId)).limit(1);
      const [claim] = await tx.select().from(securityClaims).where(eq(securityClaims.id, claimId)).limit(1);
      const checkedAt = new Date();
      if (!request || request.depositOperationToken !== terminal.operationToken || request.depositOperationType !== "capture") throw new Error("Deposit operation fence was superseded");
      if (!claim || !["APPROVED", "PROCESSING"].includes(claim.status) || claim.settlementStatus === "MANUAL_REVIEW") throw new Error("Claim is no longer settlement-eligible");
      if (request.depositStatus !== "captured" || !request.depositPaymentIntentId) throw new Error("Deposit has not been charged");
      const deposit = Number(request.depositCapturedAmount ?? request.trustDepositAmount ?? 0);
      // The approved loss may be above the deposit only for a non-return claim, and never above the maximum the borrower acknowledged.
      // The deposit part is settled here from the deposit that is already charged; the rest is charged separately (chargeAdditionalForClaim).
      const approvedLoss = Number(claim.approvedAmount || 0);
      const recovery = computeRecovery({ deposit, approvedLoss, maxLiability: isNonReturnClaimType(claim.claimType) && request.maxLiabilityAmount != null ? Number(request.maxLiabilityAmount) : null });
      const amount = recovery.depositApplied;
      if (approvedLoss <= 0 || amount <= 0 || recovery.cappedLoss < approvedLoss || !claim.reason || !Array.isArray(claim.evidence) || !claim.evidence.length || !claim.borrowerNotifiedAt) throw new Error("Approved claim does not meet settlement requirements");
      const key = `claim-settlement-${claim.id}-${amount.toFixed(2)}`;
      const additional = recovery.additional;
      const [existing] = await tx.select().from(depositSettlementOperations).where(eq(depositSettlementOperations.operationKey, key)).limit(1);
      if (existing?.status === "SETTLED") return { done: true as const, claim, request, amount, deposit, key, additional, operation: existing };
      const [op] = existing ? [existing] : await tx.insert(depositSettlementOperations).values({ claimId, requestId: request.id, operationKey: key, approvedAmount: amount.toFixed(2), stripePaymentIntentId: request.depositPaymentIntentId }).returning();
      if (existing && !["INDETERMINATE", "PROCESSING"].includes(existing.status)) await tx.update(depositSettlementOperations).set({ status: "PENDING", error: null }).where(eq(depositSettlementOperations.id, existing.id));
      await tx.update(securityClaims).set({ status: "PROCESSING", settlementStatus: "PROCESSING", updatedAt: checkedAt }).where(and(eq(securityClaims.id, claim.id), inArray(securityClaims.status, ["APPROVED", "PROCESSING"])));
      return { done: false as const, claim, request, amount, deposit, key, additional, operation: op };
    });
    operation = preflight.operation;
    if (preflight.done) {
      // The deposit part was settled earlier; the extra charge may still be owed or being retried, and is safe to re-attempt.
      await settleAdditionalForClaim(claimId, stripe);
      return preflight;
    }
    const { claim, request, amount, deposit, key, additional } = preflight;
    const [startedOperation] = await db.update(depositSettlementOperations).set({ status: "PROCESSING", error: null }).where(and(
      eq(depositSettlementOperations.id, operation.id),
      eq(depositSettlementOperations.operationKey, key),
      inArray(depositSettlementOperations.status, ["PENDING", "INDETERMINATE", "PROCESSING"]),
    )).returning({ id: depositSettlementOperations.id });
    if (!startedOperation) throw new Error("Settlement ledger operation could not enter processing");
    const refundAmount = dollars(deposit - amount);
    let refundId: string | null = null;
    if (!isSimulatedIntent(request.depositPaymentIntentId)) {
      const intent = await stripe.paymentIntents.retrieve(request.depositPaymentIntentId!);
      if (intent.status !== "succeeded") throw new Error(`Security deposit is not charged (${intent.status})`);
      if (refundAmount > 0) {
        if (hooks.beforeRefund) await hooks.beforeRefund();
        financialCallInvoked = true;
        const refund = await stripe.refunds.create(
          { payment_intent: intent.id, amount: cents(refundAmount), metadata: { operationKey: key } },
          { idempotencyKey: `${key}-refund`, maxNetworkRetries: 0 },
        );
        refundId = refund.id;
      }
    }
    await finalizeApprovedSettlement({ claim, request, operationId: operation.id, key, fenceToken: terminal.operationToken, amount, deposit, refundAmount, refundId, reconciled: false });
    await event(request.id, "DEPOSIT_SETTLED", key, { claimId, retainedAmount: amount, refundedAmount: refundAmount });
    // The owner already has the deposit part. Whatever is above the deposit is charged to the borrower's saved card now; a failure is
    // recorded on the claim (notifications, retries, restriction) and never undoes or blocks the deposit settlement above.
    const additionalResult = additional > 0 ? await settleAdditionalForClaim(claimId, stripe) : { status: "none" as const };
    return { done: true, retainedAmount: amount, releasedAmount: refundAmount, refundedAmount: refundAmount, additionalAmount: additional, additionalCharge: additionalResult.status };
  } catch (error) {
    if (operation) {
      const uncertain = financialCallInvoked && stripeOutcomeIsIndeterminate(error);
      await db.update(depositSettlementOperations).set({
        status: uncertain ? "INDETERMINATE" : "FAILED",
        error: `${uncertain ? "indeterminate" : "definitive"}: ${safeOperationError(error)}`,
      }).where(eq(depositSettlementOperations.id, operation.id));
    }
    throw error;
  } finally {
    // Do not restore a successfully finalized fence; only a failed operation is
    // released for a deterministic retry.
    const [current] = operation ? await db.select({ status: depositSettlementOperations.status }).from(depositSettlementOperations).where(eq(depositSettlementOperations.id, operation.id)).limit(1) : [];
    if (current && !["SETTLED", "INDETERMINATE", "PROCESSING"].includes(current.status)) {
      await releaseDepositTerminalClaim(terminal);
    }
  }
}

/** Final ledger/claim/request transition + borrower/owner notices for an approved settlement. */
async function finalizeApprovedSettlement(args: {
  claim: typeof securityClaims.$inferSelect; request: typeof itemRequests.$inferSelect; operationId: number; key: string;
  fenceToken: string; amount: number; deposit: number; refundAmount: number; refundId: string | null; reconciled: boolean;
}): Promise<boolean> {
  const { claim, request, operationId, key, fenceToken, amount, deposit, refundAmount, refundId, reconciled } = args;
  return db.transaction(async tx => {
    const completedAt = new Date();
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${request.id} FOR UPDATE`);
    await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${claim.id} FOR UPDATE`);
    const [owned] = await tx.select({ id: itemRequests.id }).from(itemRequests).where(and(eq(itemRequests.id, request.id), eq(itemRequests.depositOperationToken, fenceToken), eq(itemRequests.depositOperationType, "capture"))).limit(1);
    if (!owned) {
      if (reconciled) return false;
      throw new Error("Deposit operation fence was superseded");
    }
    const [eligible] = await tx.select({ id: securityClaims.id }).from(securityClaims).where(and(eq(securityClaims.id, claim.id), eq(securityClaims.status, "PROCESSING"), ne(securityClaims.settlementStatus, "MANUAL_REVIEW"))).limit(1);
    if (!eligible) {
      if (reconciled) return false;
      throw new Error("Claim became ineligible during settlement");
    }
    const [settledOperation] = await tx.update(depositSettlementOperations).set({
      status: "SETTLED", retainedAmount: amount.toFixed(2), releasedAmount: refundAmount.toFixed(2), stripeRefundId: refundId, completedAt, error: null,
    }).where(and(
      eq(depositSettlementOperations.id, operationId),
      eq(depositSettlementOperations.operationKey, key),
      inArray(depositSettlementOperations.status, ["PROCESSING", "INDETERMINATE"]),
    )).returning({ id: depositSettlementOperations.id });
    if (!settledOperation) throw new Error("Settlement ledger finalization was superseded");
    // The claim award goes to the owner's wallet here, in the same transaction that settled the operation. That update only
    // matches an operation still PROCESSING/INDETERMINATE, so a retry or a reconcile pass that reaches this point again
    // finds it SETTLED, throws above or returns false, and credits nothing a second time. We only get here after the capture
    // succeeded (the fence is held and the Stripe capture/charge was confirmed), and a failed transaction credits nothing.
    // Only an award in the wallet's currency (CAD) is credited: a request charged in USD before the move to CAD keeps its award in
    // USD, and adding USD cents to a CAD balance would be wrong. Those awards go to the admin manual-review queue to be paid out
    // by hand, and the owner is told it is being processed.
    const addedToWallet = amount > 0 && recordCurrency(request) === PLATFORM_CURRENCY;
    const manualPayout = amount > 0 && !addedToWallet;
    if (addedToWallet) {
      const award = amount.toFixed(2);
      // The ledger row is the second lock: only the caller that records it moves the balance, so even a manual or backfill
      // entry for the same claim cannot lead to a second credit.
      const recorded = await recordWalletEntry(tx, {
        userId: claim.ownerId, kind: "claim_award", amountCents: toCents(award), currency: recordCurrency(request),
        requestId: request.id, claimId: claim.id, idempotencyKey: claimAwardKey(claim.id), createdAt: completedAt,
      });
      if (recorded) {
        // A chargeback debt the owner has is paid first; only the rest reaches the wallet balance.
        const paidToDebts = await payDebtsFromCredit(tx, claim.ownerId, toCents(award), recordCurrency(request), claimAwardKey(claim.id));
        const toBalance = ((toCents(award) - paidToDebts) / 100).toFixed(2);
        await tx.update(users).set({ rentalBalance: sql`COALESCE(${users.rentalBalance}, 0) + ${toBalance}::numeric` }).where(eq(users.id, claim.ownerId));
        await tx.update(depositSettlementOperations).set({ walletCreditedAmount: award, walletCreditedAt: completedAt }).where(eq(depositSettlementOperations.id, operationId));
      }
    } else if (manualPayout) {
      await tx.insert(requestLifecycleEvents).values({
        requestId: request.id, eventType: "CLAIM_AWARD_NOT_CREDITED", idempotencyKey: `claim-award-not-credited-${claim.id}`,
        details: { claimId: claim.id, ownerId: claim.ownerId, amount: amount.toFixed(2), currency: recordCurrency(request), reason: "award is not in the wallet currency; paid out by hand" },
      }).onConflictDoNothing();
    }
    await tx.update(securityClaims).set({
      status: "SETTLED", settlementStatus: manualPayout ? "MANUAL_REVIEW" : "SETTLED", manualReviewReason: manualPayout ? AWARD_PAYOUT_MANUAL_REASON : null, updatedAt: completedAt,
    }).where(and(eq(securityClaims.id, claim.id), eq(securityClaims.status, "PROCESSING")));
    await releaseItemAfterClaimClosed(tx, request.id);
    await tx.update(itemRequests).set({
      depositStatus: "settled", depositReleasedAt: completedAt, depositRefundedAmount: refundAmount.toFixed(2), depositRetainedAmount: amount.toFixed(2),
      depositRenewalStatus: null, depositOperationToken: null, depositOperationType: null,
    }).where(and(eq(itemRequests.id, request.id), eq(itemRequests.depositOperationToken, fenceToken)));
    const amounts = { charged: deposit, refunded: refundAmount, retained: amount };
    const borrowerCopy = resolutionBorrower(amounts, request.depositCardLast4, depositKindOf(request.requestType));
    const ownerCopy = resolutionOwner(amounts, addedToWallet ? "wallet" : manualPayout ? "manual" : "none", depositKindOf(request.requestType));
    await tx.insert(notifications).values([
      { userId: claim.borrowerId, requestId: request.id, itemId: request.itemId, ...borrowerCopy },
      { userId: claim.ownerId, requestId: request.id, itemId: request.itemId, ...ownerCopy },
    ]);
    const stamp = claimResolvedStamp({ refunded: refundAmount, awarded: amount, captured: true });
    await insertClaimChatEvent(tx, claim, request.id, stamp.content, {
      ...stamp.metadata, claimId: claim.id, cardLast4: request.depositCardLast4, depositMode: request.depositMode,
    });
    return true;
  });
}

export async function markClaimDecisionDeadline(requestId: number, captureBefore: Date | null) {
  if (!captureBefore) return null;
  const deadline = new Date(captureBefore.getTime() - OVERDUE_POLICY.claimDecisionBufferHours * 3_600_000);
  const settlementStartDeadline = new Date(deadline.getTime() - OVERDUE_POLICY.CAPTURE_OPERATION_SAFETY_BUFFER_MINUTES * 60_000);
  await db.update(itemRequests).set({ claimDecisionDeadlineAt: deadline, settlementStartDeadlineAt: settlementStartDeadline }).where(eq(itemRequests.id, requestId));
  await event(requestId, "CLAIM_DEADLINES_SET", `claim-deadlines-${requestId}-${deadline.toISOString()}`, {
    claimDecisionDeadlineAt: deadline.toISOString(),
    settlementStartDeadlineAt: settlementStartDeadline.toISOString(),
  });
  return deadline;
}

/**
 * Called by the durable reminder sweep. It never calls Stripe or renews/captures:
 * an elapsed or expired temporary hold only marks the hold unsecured. Deposits
 * that a claim already charged are not constrained by the authorization window.
 */
export async function reconcileClaimDeadlines(
  now = new Date(),
  /** Restrict the pass to these requests (tests, so they never touch unrelated rows). */
  options: { onlyRequestIds?: number[] } = {},
) {
  if (options.onlyRequestIds && options.onlyRequestIds.length === 0) return { checked: 0, expired: 0 };
  const rows = await db.select({ id: itemRequests.id, expires: itemRequests.depositAuthorizationExpiresAt, depositStatus: itemRequests.depositStatus, requesterId: itemRequests.requesterId })
    .from(itemRequests).where(and(
      eq(itemRequests.depositMode, "authorization"),
      ...(options.onlyRequestIds ? [inArray(itemRequests.id, options.onlyRequestIds)] : []),
    ));
  let expired = 0;
  for (const row of rows) {
    if (["captured", "settled", "released"].includes(row.depositStatus || "")) continue;
    if (row.expires) await markClaimDecisionDeadline(row.id, row.expires);
    const changed = await db.transaction(async tx => {
      await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${row.id} FOR UPDATE`);
      const [current] = await tx.select().from(itemRequests).where(eq(itemRequests.id, row.id)).limit(1);
      if (!current?.claimDecisionDeadlineAt || current.claimDecisionDeadlineAt > now || ["EXPIRED_UNSECURED", "captured", "settled", "released"].includes(current.depositStatus || "")) return false;
      const captureFence = current.depositRenewalStatus === "terminal_action" &&
        current.depositOperationType === "capture" && !!current.depositOperationToken;
      // Fence age alone says nothing about an in-flight network outcome. Leave
      // it intact for reconcileSettlementOperation.
      if (captureFence) {
        const [existingAttention] = await tx.select({ id: notifications.id }).from(notifications).where(and(
          eq(notifications.requestId, row.id), eq(notifications.type, "settlement_reconciliation_required"),
        )).limit(1);
        if (!existingAttention && row.requesterId) await tx.insert(notifications).values({
          userId: row.requesterId, requestId: row.id, type: "settlement_reconciliation_required",
          title: "Payment reconciliation in progress", message: "A deposit payment action needs reconciliation; no second payment action has been started.",
        });
        return false;
      }
      const [expiredRequest] = await tx.update(itemRequests).set({
        depositStatus: "EXPIRED_UNSECURED", depositRenewalStatus: null,
        depositOperationToken: null, depositOperationType: null,
      }).where(and(
        eq(itemRequests.id, row.id),
        ne(itemRequests.depositStatus, "EXPIRED_UNSECURED"),
        current.depositOperationToken ? eq(itemRequests.depositOperationToken, current.depositOperationToken) : isNull(itemRequests.depositOperationToken),
      )).returning({ id: itemRequests.id });
      if (!expiredRequest) return false;
      await noteDepositUncollectible(row.id, tx, now);
        await tx.update(securityClaims).set({ settlementStatus: "MANUAL_REVIEW", manualReviewReason: "HOLD_EXPIRED", updatedAt: now })
          .where(and(eq(securityClaims.requestId, row.id), inArray(securityClaims.status, ACTIVE_CLAIM_STATUSES)));
        const activeClaims = await tx.select({ ownerId: securityClaims.ownerId, borrowerId: securityClaims.borrowerId }).from(securityClaims)
          .where(and(eq(securityClaims.requestId, row.id), inArray(securityClaims.status, ACTIVE_CLAIM_STATUSES)));
        const recipients = activeClaims.length ? [...new Set(activeClaims.flatMap(c => [c.ownerId, c.borrowerId]))] : [row.requesterId];
        // A request without a requester has nobody to notify; the expiry itself still applies.
        const notified = recipients.filter((userId): userId is number => userId !== null);
        if (notified.length) await tx.insert(notifications).values(notified.map(userId => ({
          userId, type: "deposit_unsecured", title: HOLD_EXPIRED_TITLE,
          message: HOLD_EXPIRED_BODY, requestId: row.id,
        })));
      return true;
    });
    if (changed) expired++;
  }
  return { checked: rows.length, expired };
}

/**
 * Reconciles an indeterminate settlement without age-based fence stealing.
 * Any retry uses the operation's original deterministic Stripe key.
 */
export async function reconcileSettlementOperation(
  operationId: number,
  stripe: ClaimStripeClient,
  hooks: { beforeFinancialRetry?: () => Promise<void> } = {},
) {
  const [kind] = await db.select({ operationType: itemRequests.depositOperationType, operationKey: depositSettlementOperations.operationKey }).from(depositSettlementOperations)
    .innerJoin(itemRequests, eq(itemRequests.id, depositSettlementOperations.requestId))
    .where(eq(depositSettlementOperations.id, operationId)).limit(1);
  if (kind?.operationKey?.startsWith("claim-capture-")) return reconcileClaimCaptureOperation(operationId, stripe);
  if (kind?.operationType === "cancel") return reconcileRejectedReleaseOperation(operationId, stripe);
  const snapshot = await db.transaction(async tx => {
    await tx.execute(sql`SELECT 1 FROM ${depositSettlementOperations} WHERE ${depositSettlementOperations.id} = ${operationId} FOR UPDATE`);
    const [operation] = await tx.select().from(depositSettlementOperations).where(eq(depositSettlementOperations.id, operationId)).limit(1);
    if (!operation || !operation.claimId) throw new Error("Settlement operation not found");
    if (operation.status === "SETTLED") return { settled: true as const, operation };
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${operation.requestId} FOR UPDATE`);
    await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${operation.claimId} FOR UPDATE`);
    const [request] = await tx.select().from(itemRequests).where(eq(itemRequests.id, operation.requestId)).limit(1);
    const [claim] = await tx.select().from(securityClaims).where(eq(securityClaims.id, operation.claimId)).limit(1);
    if (!request || !claim || request.depositOperationType !== "capture" || !request.depositOperationToken)
      throw new Error("Settlement capture fence is not active");
    return { settled: false as const, operation, request, claim, fenceToken: request.depositOperationToken };
  });
  if (snapshot.settled) return { status: "settled" as const };
  const approved = Number(snapshot.operation.approvedAmount);
  const deposit = Number(snapshot.request.depositCapturedAmount ?? snapshot.request.trustDepositAmount ?? 0);
  const refundAmount = dollars(deposit - approved);
  let refundId: string | null = snapshot.operation.stripeRefundId;
  const recordDefinitiveRetryFailure = async (error: unknown) => {
    await db.transaction(async tx => {
      await tx.update(depositSettlementOperations).set({ status: "FAILED", error: `definitive: ${safeOperationError(error)}` }).where(eq(depositSettlementOperations.id, operationId));
      await tx.update(securityClaims).set({ status: "APPROVED", settlementStatus: "PENDING", updatedAt: new Date() }).where(and(eq(securityClaims.id, snapshot.claim.id), eq(securityClaims.status, "PROCESSING")));
      await tx.update(itemRequests).set({ depositRenewalStatus: null, depositOperationToken: null, depositOperationType: null }).where(and(eq(itemRequests.id, snapshot.request.id), eq(itemRequests.depositOperationToken, snapshot.fenceToken)));
    });
  };

  if (!isSimulatedIntent(snapshot.request.depositPaymentIntentId)) {
    const intent = await stripe.paymentIntents.retrieve(snapshot.request.depositPaymentIntentId!);
    // The deposit was charged at claim open; anything else needs a human.
    if (intent.status !== "succeeded") return { status: "manual_processing" as const };
    if (refundAmount > 0) {
      const refunds = await stripe.refunds.list({ payment_intent: intent.id, limit: 100 });
      const prior = refunds.data.find(refund => refund.metadata?.operationKey === snapshot.operation.operationKey);
      if (prior?.status === "succeeded") {
        refundId = prior.id;
      } else if (prior) {
        return { status: "manual_processing" as const };
      } else {
        if (snapshot.operation.status !== "INDETERMINATE") return { status: "manual_processing" as const };
        if (hooks.beforeFinancialRetry) await hooks.beforeFinancialRetry();
        let refund: any;
        try {
          refund = await stripe.refunds.create({ payment_intent: intent.id, amount: cents(refundAmount), metadata: { operationKey: snapshot.operation.operationKey } }, {
            idempotencyKey: `${snapshot.operation.operationKey}-refund`, maxNetworkRetries: 0,
          });
        } catch (error) {
          if (!stripeOutcomeIsIndeterminate(error)) await recordDefinitiveRetryFailure(error);
          throw error;
        }
        refundId = refund.id;
      }
    }
  }

  const finalized = await finalizeApprovedSettlement({
    claim: snapshot.claim, request: snapshot.request, operationId, key: snapshot.operation.operationKey,
    fenceToken: snapshot.fenceToken, amount: approved, deposit, refundAmount, refundId, reconciled: true,
  });
  // A reconciled settlement is the same deposit settlement as a direct one, so the amount above the deposit follows it too.
  if (finalized) await settleAdditionalForClaim(snapshot.claim.id, stripe);
  return { status: finalized ? "settled" as const : "manual_processing" as const };
}

export async function reconcileRejectedReleaseOperation(operationId: number, stripe: ClaimStripeClient) {
  const snapshot = await db.transaction(async tx => {
    await tx.execute(sql`SELECT 1 FROM ${depositSettlementOperations} WHERE ${depositSettlementOperations.id} = ${operationId} FOR UPDATE`);
    const [operation] = await tx.select().from(depositSettlementOperations).where(eq(depositSettlementOperations.id, operationId)).limit(1);
    if (!operation?.claimId) throw new Error("Rejected release operation not found");
    if (operation.status === "SETTLED") return { settled: true as const, operation };
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${operation.requestId} FOR UPDATE`);
    const [request] = await tx.select().from(itemRequests).where(eq(itemRequests.id, operation.requestId)).limit(1);
    const [claim] = await tx.select().from(securityClaims).where(eq(securityClaims.id, operation.claimId)).limit(1);
    if (!request || !claim || claim.status !== "REJECTED" || request.depositOperationType !== "cancel" || !request.depositOperationToken)
      throw new Error("Rejected release fence is not active");
    return { settled: false as const, operation, request, claim, fenceToken: request.depositOperationToken };
  });
  if (snapshot.settled) return { status: "settled" as const };
  const simulated = isSimulatedIntent(snapshot.request.depositPaymentIntentId);
  const intent: any = simulated ? { id: snapshot.request.depositPaymentIntentId, status: "canceled" } : await stripe.paymentIntents.retrieve(snapshot.request.depositPaymentIntentId!);
  let released = false;
  let refundId = snapshot.operation.stripeRefundId;
  if (intent.status === "succeeded") {
    // Charged at claim open (or a refundable charge): the release is a full refund.
    const refunds = await stripe.refunds.list({ payment_intent: intent.id, limit: 100 });
    const prior = refunds.data.find(refund => refund.metadata?.operationKey === snapshot.operation.operationKey);
    if (prior?.status === "succeeded") { released = true; refundId = prior.id; }
    else if (!prior && snapshot.operation.status === "INDETERMINATE") {
      try {
        const refund = await stripe.refunds.create({ payment_intent: intent.id, ...refundOnly(depositRefundAmount(intent)), metadata: { operationKey: snapshot.operation.operationKey } }, {
          idempotencyKey: `${snapshot.operation.operationKey}-refund`, maxNetworkRetries: 0,
        });
        refundId = refund.id;
        released = refund.status === "succeeded";
      } catch (error) {
        if (!stripeOutcomeIsIndeterminate(error)) {
          await db.update(depositSettlementOperations).set({ status: "FAILED", error: `definitive: ${safeOperationError(error)}` }).where(eq(depositSettlementOperations.id, operationId));
          await releaseDepositFenceIfOwned(snapshot.request.id, snapshot.fenceToken);
        }
        throw error;
      }
    }
  } else if (snapshot.request.depositMode === "authorization") {
    if (intent.status === "canceled") released = true;
    else if (intent.status === "requires_capture" && snapshot.operation.status === "INDETERMINATE") {
      try {
        await stripe.paymentIntents.cancel(intent.id, {}, { idempotencyKey: `${snapshot.operation.operationKey}-cancel`, maxNetworkRetries: 0 } as any);
        released = true;
      } catch (error) {
        if (!stripeOutcomeIsIndeterminate(error)) {
          await db.update(depositSettlementOperations).set({ status: "FAILED", error: `definitive: ${safeOperationError(error)}` }).where(eq(depositSettlementOperations.id, operationId));
          await releaseDepositFenceIfOwned(snapshot.request.id, snapshot.fenceToken);
        }
        throw error;
      }
    }
  }
  if (!released) return { status: "manual_processing" as const };
  const finalized = await finalizeRejectedRelease({
    claim: snapshot.claim, request: snapshot.request, operationId, key: snapshot.operation.operationKey,
    fenceToken: snapshot.fenceToken, refundId, completedAt: new Date(), reconciled: true,
  });
  return { status: finalized ? "settled" as const : "manual_processing" as const };
}

async function releaseDepositFenceIfOwned(requestId: number, token: string) {
  await db.update(itemRequests).set({ depositRenewalStatus: null, depositOperationToken: null, depositOperationType: null })
    .where(and(eq(itemRequests.id, requestId), eq(itemRequests.depositOperationToken, token)));
}

/**
 * Final transition for a rejected claim. A deposit that was charged is
 * REFUNDED in full (phase "resolved"); a hold that was never charged is simply
 * released.
 */
async function finalizeRejectedRelease(args: {
  claim: typeof securityClaims.$inferSelect; request: typeof itemRequests.$inferSelect; operationId: number; key: string;
  fenceToken: string; refundId: string | null; completedAt: Date; reconciled: boolean;
}): Promise<boolean> {
  const { claim, request, operationId, key, fenceToken, refundId, completedAt, reconciled } = args;
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${request.id} FOR UPDATE`);
    await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${claim.id} FOR UPDATE`);
    const [owned] = await tx.select({ id: itemRequests.id }).from(itemRequests).where(and(eq(itemRequests.id, request.id), eq(itemRequests.depositOperationToken, fenceToken), eq(itemRequests.depositOperationType, "cancel"))).limit(1);
    if (!owned) {
      if (reconciled) return false;
      throw new Error("Deposit operation fence was superseded");
    }
    const [settledOperation] = await tx.update(depositSettlementOperations).set({ status: "SETTLED", stripeRefundId: refundId, completedAt, error: null }).where(and(
      eq(depositSettlementOperations.id, operationId),
      eq(depositSettlementOperations.operationKey, key),
      inArray(depositSettlementOperations.status, ["PROCESSING", "INDETERMINATE"]),
    )).returning({ id: depositSettlementOperations.id });
    if (!settledOperation) throw new Error(reconciled ? "Reconciled release ledger finalization was superseded" : "Release ledger finalization was superseded");
    await tx.update(securityClaims).set({ settlementStatus: "SETTLED", updatedAt: completedAt }).where(and(eq(securityClaims.id, claim.id), eq(securityClaims.status, "REJECTED")));
    const wasCharged = depositWasCharged(request);
    const amount = Number(request.depositCapturedAmount ?? request.trustDepositAmount ?? 0);
    await tx.update(itemRequests).set({
      depositStatus: wasCharged ? "settled" : "released", depositReleasedAt: completedAt,
      ...(wasCharged ? { depositRefundedAmount: amount.toFixed(2), depositRetainedAmount: "0.00" } : {}),
      depositRenewalStatus: null, depositOperationToken: null, depositOperationType: null,
    }).where(and(eq(itemRequests.id, request.id), eq(itemRequests.depositOperationToken, fenceToken)));
    if (wasCharged) {
      const amounts = { charged: amount, refunded: amount, retained: 0 };
      await tx.insert(notifications).values([
        { userId: claim.borrowerId, requestId: request.id, itemId: request.itemId, ...resolutionBorrower(amounts, request.depositCardLast4, depositKindOf(request.requestType)) },
        { userId: claim.ownerId, requestId: request.id, itemId: request.itemId, ...resolutionOwner(amounts, "none", depositKindOf(request.requestType)) },
      ]);
      const stamp = claimResolvedStamp({ refunded: amount, awarded: 0, captured: true });
      await insertClaimChatEvent(tx, claim, request.id, stamp.content, {
        ...stamp.metadata, claimId: claim.id, cardLast4: request.depositCardLast4, depositMode: request.depositMode,
      });
    } else {
      await tx.insert(notifications).values([
        { userId: claim.borrowerId, requestId: request.id, itemId: request.itemId, ...rejectedHoldReleasedBorrower(amount) },
        { userId: claim.ownerId, requestId: request.id, itemId: request.itemId, ...rejectedHoldReleasedOwner(amount) },
      ]);
      const stamp = claimResolvedStamp({ refunded: 0, awarded: 0, captured: false });
      await insertClaimChatEvent(tx, claim, request.id, stamp.content, {
        ...stamp.metadata, claimId: claim.id, amount, depositMode: request.depositMode,
      });
    }
    return true;
  });
}

/**
 * A rejected claim returns everything: a deposit already charged at claim open
 * is refunded in full; a hold that was never charged is released (canceled).
 */
export async function releaseRejectedClaim(claimId: number, stripe: ClaimStripeClient, now = new Date()) {
  const data = await db.transaction(async tx => {
    await tx.execute(sql`SELECT 1 FROM ${securityClaims} WHERE ${securityClaims.id} = ${claimId} FOR UPDATE`);
    const [claim] = await tx.select().from(securityClaims).where(eq(securityClaims.id, claimId)).limit(1);
    if (!claim || claim.status !== "REJECTED") throw new Error("Only a rejected claim can be released");
    await tx.execute(sql`SELECT 1 FROM ${itemRequests} WHERE ${itemRequests.id} = ${claim.requestId} FOR UPDATE`);
    const [request] = await tx.select().from(itemRequests).where(eq(itemRequests.id, claim.requestId)).limit(1);
    if (!request?.depositPaymentIntentId) throw new Error("No platform deposit is attached");
    const key = `rejected-claim-release-${claim.id}-${request.depositPaymentIntentId}`;
    const [existing] = await tx.select().from(depositSettlementOperations).where(eq(depositSettlementOperations.operationKey, key)).limit(1);
    if (existing?.status === "SETTLED") return { done: true, request, operation: existing, key, claim };
    const [operation] = existing ? [existing] : await tx.insert(depositSettlementOperations).values({
      claimId, requestId: request.id, operationKey: key, status: "PENDING", approvedAmount: "0",
      stripePaymentIntentId: request.depositPaymentIntentId, releasedAmount: request.trustDepositAmount || "0",
    }).returning();
    return { done: false, request, operation, key, claim };
  });
  if (data.done) return data;
  if (["INDETERMINATE", "PROCESSING"].includes(data.operation.status) && data.request.depositOperationType === "cancel") {
    return reconcileRejectedReleaseOperation(data.operation.id, stripe);
  }
  // An unresolved capture must be settled by its own ledger before we decide
  // between refunding and canceling.
  const [pendingCapture] = await db.select().from(depositSettlementOperations)
    .where(eq(depositSettlementOperations.operationKey, `claim-capture-${claimId}`)).limit(1);
  if (pendingCapture && ["INDETERMINATE", "PROCESSING"].includes(pendingCapture.status)) {
    const outcome = await reconcileClaimCaptureOperation(pendingCapture.id, stripe);
    if (outcome.status !== "captured") throw new Error(`A deposit charge is still being reconciled: ${outcome.reason}`);
  }
  const terminal = await claimDepositTerminalAction(data.request.id, "cancel", now);
  if (terminal.status !== "claimed") throw new Error(terminal.reason);
  let financialCallInvoked = false;
  try {
    await db.update(securityClaims).set({ settlementStatus: "PROCESSING", updatedAt: new Date() }).where(eq(securityClaims.id, claimId));
    const [startedOperation] = await db.update(depositSettlementOperations).set({ status: "PROCESSING", error: null }).where(and(
      eq(depositSettlementOperations.id, data.operation.id),
      eq(depositSettlementOperations.operationKey, data.key),
      inArray(depositSettlementOperations.status, ["PENDING", "INDETERMINATE", "PROCESSING"]),
    )).returning({ id: depositSettlementOperations.id });
    if (!startedOperation) throw new Error("Release ledger operation could not enter processing");
    // Re-read: the capture may have completed after the first snapshot.
    const [freshRequest] = await db.select().from(itemRequests).where(eq(itemRequests.id, data.request.id)).limit(1);
    const request = freshRequest || data.request;
    let refundId: string | null = null;
    if (!isSimulatedIntent(request.depositPaymentIntentId)) {
      const intent = await stripe.paymentIntents.retrieve(request.depositPaymentIntentId!);
      if (intent.status === "succeeded") {
        financialCallInvoked = true;
        const refund = await stripe.refunds.create({ payment_intent: intent.id, ...refundOnly(depositRefundAmount(intent)), metadata: { operationKey: data.key } }, { idempotencyKey: `${data.key}-refund`, maxNetworkRetries: 0 });
        refundId = refund.id;
      } else if (request.depositMode === "refundable_charge") {
        if (intent.status !== "canceled") throw new Error(`Refundable deposit is not settled (${intent.status})`);
      } else if (intent.status !== "canceled") {
        if (intent.status !== "requires_capture") throw new Error(`Hold cannot be released (${intent.status})`);
        financialCallInvoked = true;
        await stripe.paymentIntents.cancel(intent.id, {}, { idempotencyKey: `${data.key}-cancel`, maxNetworkRetries: 0 } as any);
      }
    }
    await finalizeRejectedRelease({
      claim: data.claim, request, operationId: data.operation.id, key: data.key,
      fenceToken: terminal.operationToken, refundId, completedAt: now, reconciled: false,
    });
    await event(data.request.id, "REJECTED_CLAIM_DEPOSIT_RELEASED", data.key, { claimId });
    return { done: true };
  } catch (error) {
    const uncertain = financialCallInvoked && stripeOutcomeIsIndeterminate(error);
    await db.update(depositSettlementOperations).set({
      status: uncertain ? "INDETERMINATE" : "FAILED",
      error: `${uncertain ? "indeterminate" : "definitive"}: ${safeOperationError(error)}`,
    }).where(eq(depositSettlementOperations.id, data.operation.id));
    if (!uncertain) {
      await db.update(securityClaims).set({ settlementStatus: "PENDING", updatedAt: new Date() }).where(eq(securityClaims.id, claimId));
    }
    throw error;
  } finally {
    const [operation] = await db.select({ status: depositSettlementOperations.status }).from(depositSettlementOperations).where(eq(depositSettlementOperations.id, data.operation.id)).limit(1);
    if (operation && !["SETTLED", "INDETERMINATE", "PROCESSING"].includes(operation.status)) await releaseDepositTerminalClaim(terminal);
  }
}
