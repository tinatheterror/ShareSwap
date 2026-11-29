// The API owns the fixed platform time zone and sends `startDatePassed`;
// the app only displays it.
export const REQUEST_DATES_PASSED_MESSAGE =
  "Dates have passed. Counter with new dates or decline.";

export function acceptBlockedByDates(request: {
  status: string;
  startDatePassed?: boolean;
}): boolean {
  return request.status === "PENDING" && request.startDatePassed === true;
}

/** What the server answers, whatever the reason, when a request cannot be accepted right now (api-server/src/sharecoin-funds.ts). */
export const REQUEST_NOT_ACCEPTABLE_NOW_CODE = "REQUEST_NOT_ACCEPTABLE_NOW";
export const REQUEST_NOT_ACCEPTABLE_NOW_MESSAGE = "This can't be accepted right now. Please try again later.";

/** One request at a time: while another request on the item is accepted (or still open after its return), the owner can't accept another. */
export const ITEM_HAS_ACCEPTED_REQUEST_CODE = "ITEM_HAS_ACCEPTED_REQUEST";
export const ITEM_HAS_ACCEPTED_REQUEST_MESSAGE = "You already have an accepted request for this item.";

// From accepted until it ends: the statuses in which a request holds the item.
const HOLDING_REQUEST_STATUSES = [
  "ACCEPTED", "DEPOSIT_CONFIRMED", "AWAITING_HANDOFF_CONFIRM", "HANDOFF_CONFIRMED", "IN_PROGRESS", "RETURN_REQUESTED",
  "RETURN_DUE", "OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE", "NON_RETURN_REVIEW", "DISPUTED", "HANDOFF_DISPUTED", "HANDOFF_FLAGGED",
];

/**
 * Whether the owner's Accept is disabled because the item already has an accepted request. The server says so on a pending request
 * (`acceptBlocked`); when that field is missing, the other requests already loaded for the same item are checked as a fallback.
 */
export function acceptBlockedByAcceptedRequest(
  request: { id: number; status: string; acceptBlocked?: boolean; item?: { id: number } | null },
  allRequests: readonly { id: number; status: string; item?: { id: number } | null }[] | undefined,
): boolean {
  if (request.status !== "PENDING") return false;
  if (typeof request.acceptBlocked === "boolean") return request.acceptBlocked;
  const itemId = request.item?.id;
  if (itemId == null || !allRequests) return false;
  return allRequests.some((other) => other.id !== request.id && other.item?.id === itemId && HOLDING_REQUEST_STATUSES.includes(other.status));
}
