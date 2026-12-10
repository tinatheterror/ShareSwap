import { and, eq, isNull } from "drizzle-orm";
import { db, itemRequests, items } from "@workspace/db";

/**
 * The maximum non-return charge and the card-charge consent that goes with it, for an in-app borrow.
 *
 * They are normally recorded when the request is sent (the borrower ticks the box). An in-person borrow records nothing, so one that is
 * later switched to an in-app deposit by a counter-offer (proposed by either side) reaches "Confirm your borrow" with no maximum on it. Any
 * in-app borrow in that state must have the borrower acknowledge the maximum before a card is touched; this records it at that point.
 */
export const REPLACEMENT_VALUE_ACK_REQUIRED_CODE = "REPLACEMENT_VALUE_ACK_REQUIRED";
export const REPLACEMENT_VALUE_ACK_REQUIRED_MESSAGE = "Please confirm the maximum charge if the item is not returned before paying the deposit.";

type TermsRequest = { requestType?: string | null; depositMethod?: string | null; maxLiabilityAmount?: string | number | null };
type TermsItem = { replacementValue?: string | number | null };

/** An in-app borrow of an item with a value, that has no recorded maximum charge. */
export function needsNonReturnTerms(request: TermsRequest, item: TermsItem): boolean {
  if (request.requestType !== "BORROW") return false;
  if ((request.depositMethod ?? "in_app") !== "in_app") return false;
  if (request.maxLiabilityAmount !== null && request.maxLiabilityAmount !== undefined) return false;
  return Number(item.replacementValue) > 0;
}

/**
 * Called before the borrower's deposit is paid. Returns null when the terms are already recorded (or not needed), or have just been recorded
 * because the borrower acknowledged them; otherwise the 400 to send. Only the borrower is asked: anyone else is left to the caller's own checks.
 */
export async function ensureNonReturnTerms(
  requestId: number,
  userId: number,
  acknowledged: boolean,
): Promise<{ status: number; body: { error: string; code: string } } | null> {
  if (!Number.isInteger(requestId)) return null;
  const [row] = await db
    .select({ request: itemRequests, item: items })
    .from(itemRequests)
    .innerJoin(items, eq(items.id, itemRequests.itemId))
    .where(eq(itemRequests.id, requestId))
    .limit(1);
  if (!row || row.request.requesterId !== userId) return null;
  if (!needsNonReturnTerms(row.request, row.item)) return null;
  if (!acknowledged) {
    return { status: 400, body: { error: REPLACEMENT_VALUE_ACK_REQUIRED_MESSAGE, code: REPLACEMENT_VALUE_ACK_REQUIRED_CODE } };
  }
  const now = new Date();
  await db.update(itemRequests).set({
    maxLiabilityAmount: Number(row.item.replacementValue).toFixed(2),
    maxLiabilityCurrency: row.item.valuationCurrency || "CAD",
    replacementValueAcknowledgedAt: now,
    offSessionConsentAt: now,
  }).where(and(eq(itemRequests.id, requestId), isNull(itemRequests.maxLiabilityAmount)));
  return null;
}
