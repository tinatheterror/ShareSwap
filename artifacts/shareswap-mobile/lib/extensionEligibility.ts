/**
 * A rental can only be extended before its return deadline (the extra days are paid for): the same rule the web chat uses,
 * with returnDeadlineAt first and the end date when there is none. A borrow is never "past due" for this purpose, because it
 * can be extended before or after the due time.
 */
export function rentalPastReturnDeadline(
  request: { requestType?: string | null; returnDeadlineAt?: string | Date | null; endDate?: string | Date | null } | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!request || request.requestType !== "RENT") return false;
  const deadline = request.returnDeadlineAt || request.endDate;
  return !!deadline && new Date(deadline).getTime() <= now;
}
