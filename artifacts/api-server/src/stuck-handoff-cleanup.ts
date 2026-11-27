import { and, eq, inArray, notInArray } from "drizzle-orm";
import { db, itemRequests, rentalPayouts } from "@workspace/db";
import type { DepositRenewalStripeClient } from "./deposit-renewal-service";
import { resolveHandoffDispute } from "./handoff-dispute-service";
import { resolveFrozenRentalEarnings } from "./rental-earnings-freeze";

/**
 * One-off boot cleanup for the removal of handoff disputes.
 *
 * Members now confirm a handoff only by entering the code, and ShareSwap no longer mediates a handoff. A request that an earlier version
 * left in a state nothing can move any more is put back in a state the rest of the app understands:
 *
 *   HANDOFF_DISPUTED / HANDOFF_FLAGGED  -> CANCELLED, through the same refund path an admin's "the handoff did not happen" decision
 *       used (handoff-dispute-service.ts): the rental payment, platform fee and deposit (including its processing fee) are refunded,
 *       the ShareCoin hold is released and any earnings that were frozen for it are reversed.
 *   AWAITING_HANDOFF_CONFIRM            -> back to DEPOSIT_CONFIRMED (or ACCEPTED when no deposit step applies) with the one-sided
 *       confirmation cleared, so the code can still complete it and the handoff deadline can still expire it.
 *   frozen rental earnings left on a request that is no longer disputed -> settled with it (reversed when the request ended
 *       without a handoff, released to the owner otherwise).
 *
 * It is idempotent (a second run finds nothing), does nothing on an empty database, and never throws: a failure is logged and the
 * boot goes on, because the rows it could not move simply stay as they are until the next boot.
 */
export const STUCK_DISPUTE_STATUSES = ["HANDOFF_DISPUTED", "HANDOFF_FLAGGED"] as const;

export interface StuckHandoffCleanupResult {
  cancelled: number[];
  reverted: number[];
  earningsSettled: number[];
  failed: { requestId: number; error: string }[];
}

type Log = (line: string) => void;

export async function cleanupStuckHandoffRequests(options: {
  /** Called only when a request has to be refunded; a lookup that fails is logged and the refunds are skipped. */
  getStripe: () => Promise<DepositRenewalStripeClient>;
  log?: Log;
  onlyRequestIds?: number[];
}): Promise<StuckHandoffCleanupResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const result: StuckHandoffCleanupResult = { cancelled: [], reverted: [], earningsSettled: [], failed: [] };
  const scoped = options.onlyRequestIds;
  const inScope = (id: number) => !scoped || scoped.includes(id);
  try {
    const disputed = (await db.select({ id: itemRequests.id }).from(itemRequests)
      .where(inArray(itemRequests.status, [...STUCK_DISPUTE_STATUSES]))).map((r) => r.id).filter(inScope);

    if (disputed.length > 0) {
      let stripe: DepositRenewalStripeClient | null = null;
      try {
        stripe = await options.getStripe();
      } catch (error) {
        log(`[handoff-cleanup] ${disputed.length} disputed or flagged request(s) left as they are: Stripe is not available (${(error as Error).message})`);
      }
      if (stripe) {
        for (const requestId of disputed) {
          try {
            const outcome = await resolveHandoffDispute({ requestId, decision: "borrower", adminId: null, stripe });
            if (outcome.status === 200) result.cancelled.push(requestId);
            else result.failed.push({ requestId, error: String((outcome.body as { error?: string }).error ?? outcome.status) });
          } catch (error) {
            result.failed.push({ requestId, error: (error as Error).message });
          }
        }
      }
    }

    const waiting = (await db.select().from(itemRequests).where(eq(itemRequests.status, "AWAITING_HANDOFF_CONFIRM"))).filter((r) => inScope(r.id));
    for (const row of waiting) {
      try {
        const hadDepositStep = row.requestType === "BORROW" || row.requestType === "RENT";
        const back = hadDepositStep && (row.depositPaymentIntentId || row.depositStatus) ? "DEPOSIT_CONFIRMED" : "ACCEPTED";
        const [moved] = await db.update(itemRequests).set({
          status: back,
          ownerConfirmedHandoff: false, ownerConfirmedHandoffAt: null,
          borrowerConfirmedHandoff: false, borrowerConfirmedHandoffAt: null,
          ownerDeniedHandoff: false, borrowerDeniedHandoff: false,
          handoffConfirmDeadline: null, handoffRemindersLevel: 0,
        } as any).where(and(eq(itemRequests.id, row.id), eq(itemRequests.status, "AWAITING_HANDOFF_CONFIRM"))).returning({ id: itemRequests.id });
        if (moved) result.reverted.push(row.id);
      } catch (error) {
        result.failed.push({ requestId: row.id, error: (error as Error).message });
      }
    }

    // Earnings still frozen for a request that is no longer disputed (a dispute closed some other way): settle them with the request.
    const frozen = await db.select({ requestId: rentalPayouts.requestId, status: itemRequests.status })
      .from(rentalPayouts)
      .innerJoin(itemRequests, eq(itemRequests.id, rentalPayouts.requestId))
      .where(and(eq(rentalPayouts.status, "frozen"), notInArray(itemRequests.status, [...STUCK_DISPUTE_STATUSES])));
    for (const row of frozen) {
      if (row.requestId === null || !inScope(row.requestId)) continue;
      try {
        const ended = ["CANCELLED", "DECLINED", "EXPIRED"].includes(row.status);
        await resolveFrozenRentalEarnings(row.requestId, ended ? "borrower" : "owner");
        result.earningsSettled.push(row.requestId);
      } catch (error) {
        result.failed.push({ requestId: row.requestId, error: (error as Error).message });
      }
    }
  } catch (error) {
    log(`[handoff-cleanup] skipped: ${(error as Error).message}`);
    return result;
  }
  if (result.cancelled.length || result.reverted.length || result.earningsSettled.length || result.failed.length) {
    log(`[handoff-cleanup] cancelled ${result.cancelled.length}, reopened for the code ${result.reverted.length}, earnings settled ${result.earningsSettled.length}, failed ${result.failed.length}${result.failed.length ? ` (${result.failed.map((f) => `#${f.requestId}: ${f.error}`).join("; ")})` : ""}`);
  }
  return result;
}
