import { db, itemRequests, items, messages, notifications, rentalPayouts, users } from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  claimDepositTerminalAction,
  releaseDepositTerminalClaim,
  resolveClaimedDepositIntents,
  type DepositRelease,
  type DepositRenewalStripeClient,
} from "./deposit-renewal-service";
import * as depositCopy from "./deposit-copy";
import {
  composeCancelMessage,
  renterRefundBanner,
  REQUEST_ALREADY_CANCELLED_MESSAGE,
  type CancelDepositState,
} from "./cancel-copy";
import { classifyDepositState, depositWasPlaced } from "./deposit-state";
import { applyCancellationAfterDepositPenalty } from "./trust-score-service";
import { buildRefundLedgerRows, insertRefundLedger, refundUpfrontCharges, type UpfrontRefund } from "./request-refunds";
import { usersAreBlocked } from "./content-visibility";
import { releaseHold } from "./sharecoin-funds";

// Cancelling a BORROW or RENT request (POST /api/requests/:id/cancel).
//
//   - Cancelling is free for the borrower or renter: no trust-score penalty. An OWNER who cancels after the deposit was authorized or paid
//     loses CANCEL_PENALTY_POINTS trust points (the owner's cancel dialog says so first; no acknowledgement step). No penalty for a block
//     cancel, a cancel before payment, or an in-person deposit. (Members who cancel after acceptance three or more times in 30 days are
//     flagged for admins; see cancellation-flags.ts. Nothing happens automatically.)
//   - What is refunded depends on who cancelled (the processing fee is the one thing that can stay):
//       the requester (borrower / renter) cancels   -> everything except the processing fee: the platform fee, the
//                                                      rental payment (rental only; its fee stays), a held deposit
//                                                      released, a refundable deposit refunded (deposit only; its fee stays)
//       the owner cancels, or a block lies between  -> everything, the processing fee included
//     A hold has no fee: it is simply released. Nothing is ever captured.
//   - Stripe goes first (fees, then the deposit). If any call fails, the request and the
//     notifications are untouched and the caller can simply retry: every call has a deterministic key.
//     Then the status change, notifications and chat land in one transaction.
//   - Cancelling twice does nothing the second time.
//
// SWAP and GIFT do not come through here; they keep the original handler in routes.ts.


/**
 * What the other person is told when a request is cancelled. A gift, swap or rental is named for what it is; a borrow says who
 * cancelled it. `cancelledByLabel` is "The owner" or "The borrower".
 */
export function requestCancelledNotice(requestType: string | null | undefined, itemName: string, cancelledByLabel: string): string {
  if (requestType === "GIFT") return `"${itemName}" gift request cancelled`;
  if (requestType === "SWAP") return `"${itemName}" swap request cancelled`;
  if (requestType === "RENT") return `"${itemName}" rental request cancelled`;
  return `"${itemName}" — ${cancelledByLabel.toLowerCase()} cancelled the request.`;
}

/** The trust points an owner loses for cancelling a borrow or rental after its deposit was paid. */
export const CANCEL_PENALTY_POINTS = 5;

export const CANCEL_REASONS = ["user_requested", "changed_plans", "item_unavailable", "other"] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];
export const DEFAULT_CANCEL_REASON: CancelReason = "user_requested";
/** Stored as the cancel reason when a block lies between the two people, whatever reason the app sent. */
export const BLOCKED_CANCEL_REASON = "user_blocked";

/** HANDOFF_CONFIRMED is deliberately absent: the item may already have changed hands. */
export const CANCELABLE_STATUSES = ["PENDING", "ACCEPTED", "DEPOSIT_CONFIRMED"] as const;
export const CANCELLABLE_REQUEST_TYPES = ["BORROW", "RENT"] as const;

type RequestRow = typeof itemRequests.$inferSelect;

export interface CancelDeps {
  stripe: DepositRenewalStripeClient;
  /** Runs after the cancel commits; failures are ignored. */
  onItemFreed?: (itemId: number, itemName: string) => void | Promise<void>;
  /** Native push; failures are ignored. */
  push?: (
    userId: number,
    payload: { title: string; body: string; data?: Record<string, unknown> },
  ) => void | Promise<void>;
}

export interface CancelInput {
  requestId: number;
  actorId: number;
  /** From the request body; unknown values are rejected, absent means the default. */
  reason?: unknown;
}

export interface CancelResult {
  status: number;
  body: Record<string, unknown>;
}

// ── Deposit state (deposit-state.ts) ───────────────────────────────────────────

export { classifyDepositState } from "./deposit-state";

function parseReason(raw: unknown): CancelReason | null {
  if (raw === undefined || raw === null || raw === "") return DEFAULT_CANCEL_REASON;
  return typeof raw === "string" && (CANCEL_REASONS as readonly string[]).includes(raw) ? (raw as CancelReason) : null;
}

function statusRejection(status: string): CancelResult | null {
  if ((CANCELABLE_STATUSES as readonly string[]).includes(status)) return null;
  if (status === "HANDOFF_CONFIRMED") {
    return {
      status: 409,
      body: {
        code: "HANDOFF_ALREADY_CONFIRMED",
        error: "The handoff was already confirmed. Return the item or open a dispute instead.",
        currentStatus: status,
      },
    };
  }
  return {
    status: 400,
    body: { code: "INVALID_STATUS", error: "Cannot cancel request in current status", currentStatus: status },
  };
}

const alreadyCancelled = (request: RequestRow): CancelResult => ({
  status: 200,
  body: {
    success: true,
    alreadyCancelled: true,
    request: {
      id: request.id,
      status: "CANCELLED",
      // As recorded by the first cancel (null for requests cancelled before the record existed).
      cancelledAt: request.cancelledAt?.toISOString() ?? null,
      cancelledBy: request.cancelledBy ?? null,
      cancelledFromStatus: request.cancelledFromStatus ?? null,
    },
    outcome: null,
    message: REQUEST_ALREADY_CANCELLED_MESSAGE,
  },
});

const dollars = (cents: number | null | undefined) => (typeof cents === "number" ? cents / 100 : null);

// ── The cancel ───────────────────────────────────────────────────────────────

export async function cancelBorrowRentRequest(
  input: CancelInput,
  deps: CancelDeps,
  now: Date = new Date(),
): Promise<CancelResult> {
  const { requestId, actorId } = input;
  const reason = parseReason(input.reason);
  if (!reason) {
    return {
      status: 400,
      body: { code: "INVALID_REASON", error: "Unknown cancellation reason", allowed: [...CANCEL_REASONS] },
    };
  }

  const [row] = await db
    .select()
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(eq(itemRequests.id, requestId))
    .limit(1);
  if (!row) return { status: 404, body: { error: "Request not found" } };

  const item = row.items;
  const isOwner = item.ownerId === actorId;
  const isRequester = row.item_requests.requesterId === actorId;
  if (!isOwner && !isRequester) return { status: 403, body: { error: "Unauthorized" } };

  if (row.item_requests.status === "CANCELLED") return alreadyCancelled(row.item_requests);
  const earlyRejection = statusRejection(row.item_requests.status);
  if (earlyRejection) return earlyRejection;

  const claim = await claimDepositTerminalAction(requestId, "cancel", now);
  if (claim.status !== "claimed") {
    return { status: 409, body: { code: "BUSY", error: claim.reason } };
  }
  const request = claim.request;

  // Everything below is decided on the row as it is under the lock.
  if (request.status === "CANCELLED") {
    await releaseDepositTerminalClaim(claim);
    return alreadyCancelled(request);
  }
  const lockedRejection = statusRejection(request.status);
  if (lockedRejection) {
    await releaseDepositTerminalClaim(claim);
    return lockedRejection;
  }

  const depositState = classifyDepositState(request);
  // After a block either person may cancel before the handoff with everything given back, the processing fee included: neither side can be
  // made to keep dealing with the other. The same goes for an owner who cancels. Only a requester who walks away from a charged
  // borrow or a rental forfeits the processing fee (Stripe keeps its cost of the charge either way).
  const blocked = await usersAreBlocked(item.ownerId!, request.requesterId!);
  const keepProcessingFee = isRequester && !blocked;
  // Only the owner, only once the deposit was paid, and never when a block forced the cancel.
  const penalty = isOwner && !blocked && depositWasPlaced(depositState);

  // ── Stripe first. Fees, then the deposit: if the last step fails the deposit is still in place. ──
  let upfront: UpfrontRefund[];
  let releases: DepositRelease[];
  try {
    upfront = await refundUpfrontCharges(request, deps.stripe, { keyPrefix: "cancel", keepProcessingFee });
    releases = await resolveClaimedDepositIntents(claim, deps.stripe, "cancel", {
      cancelIdempotencyKey: (paymentIntentId) => `cancel-${requestId}-${paymentIntentId}`,
      keepProcessingFee,
    });
  } catch (error) {
    await releaseDepositTerminalClaim(claim).catch(() => {});
    console.error(
      `[cancel] could not release the payments for request ${requestId} (deposit intent ${request.depositPaymentIntentId ?? "none"}); left as it was, safe to retry:`,
      error,
    );
    return {
      status: 502,
      body: {
        code: "REFUND_FAILED",
        error: "We couldn't release your payment. Nothing was changed — please try again.",
        retryable: true,
      },
    };
  }

  // What Stripe did, for the refund ledger (including the processing fee it kept). Never blocks the cancel.
  const ledger = await buildRefundLedgerRows(deps.stripe, request, upfront, releases);

  const otherPartyId = isOwner ? request.requesterId! : item.ownerId!;
  const hadDeposit = Boolean(request.depositPaymentIntentId);
  const cancelledByLabel = isOwner ? "The owner" : "The borrower";
  const cancelNotice = requestCancelledNotice(request.requestType, item.name, cancelledByLabel);
  const depositAmount = request.trustDepositAmount === null ? null : Number(request.trustDepositAmount);
  // The processing fee came back with the deposit (the owner cancelled, or the two people are blocked): the borrower's stamp says so.
  const depositFeeRefunded = releases.some((r) => (r.refundedFeeCents ?? 0) > 0);
  // A paid rental's own payment went back (paid on its own, or as part of the one combined payment): the stamp names the rental fee. The
  // processing fee is named too only when it came back (not when the renter cancelled).
  const rentalFeeRefunded =
    request.requestType === "RENT" &&
    (depositFeeRefunded || releases.some((r) => (r.rentalRefundedCents ?? 0) > 0) || upfront.some((refund) => refund.kind === "rental_refund" && Boolean(refund.refundId)));

  const platformFee = upfront.find((r) => r.kind === "platform_fee_refund");
  const rental = upfront.find((r) => r.kind === "rental_refund");
  const platformFeeRefunded = dollars(platformFee?.amountCents);
  // A rental whose deposit was charged is one payment: its rental comes back with the deposit release, not as a separate refund.
  const combinedRentalCents = releases.reduce((sum, r) => sum + (r.rentalRefundedCents ?? 0), 0);
  const rentalRefunded = dollars(rental?.amountCents) ?? (combinedRentalCents > 0 ? combinedRentalCents / 100 : null);
  const deposit =
    depositState === "authorized" ? "hold_released"
    : depositState === "charged" ? "charge_refunded"
    : depositState === "in_person" ? "in_person"
    : "none";
  const shownDepositAmount = depositState === "authorized" || depositState === "charged" ? depositAmount : null;
  // The processing fee a requester forfeited: left on a refundable deposit charge, or on the rental payment (the request records its fee).
  const keptCents =
    (releases.find((r) => r.retainedFeeCents)?.retainedFeeCents ?? 0) +
    (keepProcessingFee && rental?.refundId ? Math.round(Number(request.rentalProcessingFee ?? 0) * 100) : 0);
  const processingFeeKept = keptCents > 0 ? keptCents / 100 : null;
  const rentalRefundedUnknown = Boolean(rental && rental.amountCents === null && rental.refundId);
  const platformFeeUnknown = Boolean(platformFee && platformFee.amountCents === null && platformFee.refundId);

  // What went back to the requester's card, for their banner (also stored on the cancellation event, so the renter sees it when the owner cancels).
  // A rental paid on its own comes back as one refund that carries its processing fee (unless the requester cancelled): split it for the banner.
  const upfrontFeeCents = rental?.amountCents != null && !keepProcessingFee ? Math.min(rental.amountCents, Math.round(Number(request.rentalProcessingFee ?? 0) * 100)) : 0;
  const feeBackCents = releases.reduce((sum, r) => sum + (r.refundedFeeCents ?? 0), 0) + upfrontFeeCents;
  const rentalFeeShown = rentalRefunded !== null && upfrontFeeCents > 0 ? Math.round(rentalRefunded * 100 - upfrontFeeCents) / 100 : rentalRefunded;
  const refundBanner = renterRefundBanner({
    ...(rentalRefunded !== null || rentalRefundedUnknown ? { rentalFee: rentalFeeShown } : {}),
    ...(depositState === "charged" ? { deposit: depositAmount } : {}),
    ...(platformFeeRefunded !== null || platformFeeUnknown ? { platformFee: platformFeeRefunded } : {}),
    ...(feeBackCents > 0 ? { processingFee: feeBackCents / 100 } : {}),
    processingFeeKept,
    depositHoldReleased: depositState === "authorized",
    depositHoldAmount: depositAmount,
  });

  let finalized: boolean;
  let penaltyPoints = 0;
  try {
    finalized = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(itemRequests)
        .set({
          status: "CANCELLED",
          depositStatus: hadDeposit ? "released" : null,
          depositReleasedAt: hadDeposit ? now : null,
          depositPreviousPaymentIntentId: null,
          depositRenewalStatus: null,
          depositOperationToken: null,
          depositOperationType: null,
          // Keep the cancelled thread in the active inbox until the other party reads the event.
          unarchivedAt: now,
          // The cancellation record.
          cancelledAt: now,
          cancelledBy: actorId,
          cancelledFromStatus: request.status,
          cancelReason: blocked ? BLOCKED_CANCEL_REASON : reason,
          // True when the owner lost trust points for this cancel (older rows may say true for either side).
          cancelledWithPenalty: penalty,
          cancelDepositState: depositState,
        })
        .where(
          and(
            eq(itemRequests.id, requestId),
            eq(itemRequests.depositRenewalStatus, "terminal_action"),
            eq(itemRequests.depositOperationToken, claim.operationToken),
            request.depositPaymentIntentId
              ? eq(itemRequests.depositPaymentIntentId, request.depositPaymentIntentId)
              : isNull(itemRequests.depositPaymentIntentId),
          ),
        )
        .returning({ id: itemRequests.id });
      if (!updated) return false;

      await insertRefundLedger(tx, requestId, "cancel", ledger);
      // Whoever cancelled, the coins reserved for this borrow are free again.
      await releaseHold(tx, requestId, "cancelled");
      await tx.update(items).set({ isAvailable: true, updatedAt: now }).where(eq(items.id, item.id));

      // Void any held rental payout and reverse the owner's pending balance.
      const [heldPayout] = await tx
        .select({ id: rentalPayouts.id, netAmount: rentalPayouts.netAmount, userId: rentalPayouts.userId })
        .from(rentalPayouts)
        .where(and(eq(rentalPayouts.requestId, requestId), eq(rentalPayouts.status, "held")))
        .limit(1);
      if (heldPayout) {
        await tx.update(rentalPayouts).set({ status: "cancelled" }).where(eq(rentalPayouts.id, heldPayout.id));
        const reverseAmount = parseFloat(heldPayout.netAmount || "0");
        if (reverseAmount > 0) {
          await tx
            .update(users)
            .set({ pendingRentalBalance: sql`GREATEST(0, COALESCE(${users.pendingRentalBalance}, 0) - ${reverseAmount})` })
            .where(eq(users.id, heldPayout.userId));
        }
      }

      // The cancellation event, same shape the chat already understands.
      await tx.insert(messages).values({
        senderId: actorId,
        receiverId: otherPartyId,
        content: "request_cancelled",
        messageType: "event",
        metadata: { eventType: "request_cancelled", cancelledByRole: isOwner ? "owner" : "requester", itemName: item.name, ...(refundBanner ? { refundBanner } : {}) },
        requestId,
      });
      if (hadDeposit && request.depositMethod !== "in_person") {
        const refundable = request.depositMode === "refundable_charge";
        const amount = Number(request.trustDepositAmount ?? 0);
        await tx.insert(messages).values({
          senderId: item.ownerId!,
          receiverId: request.requesterId!,
          content: refundable ? depositCopy.refundableRefundedChat(amount, depositFeeRefunded, rentalFeeRefunded) : depositCopy.holdReleasedChat(amount),
          messageType: "event",
          metadata: { eventType: "deposit_released", depositMode: refundable ? "refundable_charge" : "authorization", amount, ...(refundable && depositFeeRefunded ? { processingFeeRefunded: true } : {}), ...(refundable && rentalFeeRefunded ? { rentalFeeRefunded: true } : {}) },
          requestId,
        });
      }

      await tx.insert(notifications).values({
        userId: otherPartyId,
        type: "request_cancelled",
        title: "Request Cancelled",
        message: cancelNotice,
        itemId: item.id,
        requestId,
        isRead: false,
      });

      if (penalty) {
        const result = await applyCancellationAfterDepositPenalty(actorId, requestId, item.id, tx);
        penaltyPoints = result.pointsDeducted;
        if (penaltyPoints > 0) {
          await tx.insert(notifications).values({
            userId: actorId,
            type: "trust_score_changed",
            title: `Trust score −${penaltyPoints}`,
            message: `Trust score −${penaltyPoints} for cancelling after the deposit was paid.`,
            itemId: item.id,
            requestId,
            isRead: false,
          });
        }
      }

      return true;
    });
  } catch (error) {
    await releaseDepositTerminalClaim(claim).catch(() => {});
    console.error(`[cancel] could not record the cancellation of request ${requestId}; safe to retry:`, error);
    return {
      status: 500,
      body: { code: "CANCEL_FAILED", error: "Failed to cancel request", retryable: true },
    };
  }

  if (!finalized) {
    // The claim was superseded between the Stripe calls and the commit. Nothing here changed.
    return { status: 409, body: { code: "BUSY", error: "Request changed before cancellation could complete" } };
  }

  // After the commit: availability alerts and push. Failures never undo the cancel.
  if (deps.onItemFreed) await Promise.resolve(deps.onItemFreed(item.id, item.name)).catch(() => {});
  if (deps.push) {
    await Promise.resolve(
      deps.push(otherPartyId, {
        title: "Request Cancelled",
        body: cancelNotice,
        data: { screen: "chat", chatUserId: actorId, requestId, itemId: item.id },
      }),
    ).catch(() => {});
  }


  return {
    status: 200,
    body: {
      success: true,
      alreadyCancelled: false,
      request: {
        id: requestId,
        status: "CANCELLED",
        cancelledAt: now.toISOString(),
        cancelledBy: actorId,
        cancelledFromStatus: request.status,
      },
      outcome: {
        deposit,
        depositAmount: shownDepositAmount,
        platformFeeRefunded,
        rentalRefunded,
        processingFeeKept,
      },
      message: (!isOwner && refundBanner) || composeCancelMessage({
        requestType: request.requestType,
        role: isOwner ? "owner" : "requester",
        depositState,
        depositAmount: shownDepositAmount,
        platformFeeRefunded,
        rentalRefunded,
        platformFeeRefundedUnknownAmount: platformFeeUnknown,
        rentalRefundedUnknownAmount: rentalRefundedUnknown,
        processingFeeKept,
      }),
    },
  };
}
