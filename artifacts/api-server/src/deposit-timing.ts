import { borrowDays, borrowDepositMode } from "./deposit-bands";
import { addCalendarDays, requestCalendarDay, startOfLocalDay, timezoneForRequest } from "./request-dates";

/**
 * When a borrower can pay the deposit HOLD for an in-app borrow of 3 days or less.
 *
 * The hold lasts about seven days from the moment it is placed, so it is placed late: the "Pay deposit" button opens at 12:00 AM
 * (Vancouver time) on the day BEFORE the start date, and not before. A request accepted after that moment (a start within 24 hours) can pay
 * at once. Charged deposits (a borrow of 4 days or more, every rental) are not timed: they can be paid as soon as the request is accepted.
 */

type TimingRequest = {
  requestType?: string | null;
  depositMethod?: string | null;
  depositMode?: string | null;
  startDate?: unknown;
  endDate?: unknown;
};

/** True for a borrow whose deposit is (or, until a card says otherwise, will be) a held authorization taken in the app. */
export function isHoldBorrow(request: TimingRequest): boolean {
  if (request.requestType !== "BORROW") return false;
  if ((request.depositMethod ?? "in_app") !== "in_app") return false;
  // A request already switched to a refundable charge (a card whose hold window was too short) is no longer a hold.
  if (request.depositMode === "refundable_charge") return false;
  if (request.depositMode === "authorization") return true;
  const start = request.startDate ? new Date(request.startDate as string | Date) : null;
  const end = request.endDate ? new Date(request.endDate as string | Date) : null;
  if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return false;
  return borrowDepositMode(borrowDays(start, end)) === "authorization";
}

/** The instant the deposit can first be paid: the start of the day before the start date, Vancouver time. Null without a start date. */
export function depositOpensAt(startDate: unknown, timeZone: string = timezoneForRequest()): Date | null {
  const day = requestCalendarDay(startDate);
  if (!day) return null;
  return startOfLocalDay(addCalendarDays(day, -1), timeZone);
}

/** The opening instant of a hold borrow's deposit, or null for any other request (those can pay at once). */
export function holdDepositOpensAt(request: TimingRequest): Date | null {
  return isHoldBorrow(request) ? depositOpensAt(request.startDate) : null;
}

/** True when the deposit cannot be paid yet. */
export function depositNotYetOpen(request: TimingRequest, now: Date = new Date()): boolean {
  const opensAt = holdDepositOpensAt(request);
  return !!opensAt && now.getTime() < opensAt.getTime();
}

export const DEPOSIT_NOT_OPEN_CODE = "DEPOSIT_NOT_OPEN";

/** "Dec 7": the day the button opens, in Vancouver time, as the button label shows it. */
export function formatDepositOpensDay(opensAt: Date, timeZone: string = timezoneForRequest()): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(opensAt);
}

export function depositNotOpenMessage(opensAt: Date): string {
  return `The deposit can be paid from ${formatDepositOpensDay(opensAt)}, the day before the borrow starts.`;
}

export const DEPOSIT_OPEN_NOTIFICATION_TYPE = "deposit_open";
export const depositOpenCopy = (itemName: string) => ({
  type: DEPOSIT_OPEN_NOTIFICATION_TYPE,
  title: "You can now pay the deposit",
  message: `You can now pay the deposit for ${itemName}.`,
});

/** What the owner sees in place of the handoff code until the borrower's deposit hold is placed. */
/** The same, for a charged borrow or a rental: nothing is shown until the borrower has paid. */
export const OWNER_CODE_WAITING_FOR_PAYMENT = "Code will be available once the borrower has paid.";
export const OWNER_CODE_WAITING_FOR_HOLD = "Waiting for the borrower to place their deposit hold.";

// ── Handoff timing (borrows and rentals) ─────────────────────────────────────────────────────────
// The handoff cannot happen before 12:00 AM (Vancouver time) on the day before the start date: the same moment the Pay deposit button opens
// for a hold. Until then the owner sees "Handoff opens Dec 7." in place of the code, and the code cannot be entered. The return date and the
// pricing are untouched, and gifts and swaps have no such wait. A request accepted after that moment (a start within 24 hours) is open at once.

export const HANDOFF_NOT_OPEN_CODE = "HANDOFF_NOT_OPEN";

type HandoffTimingRequest = { requestType?: string | null; startDate?: unknown; counterStartDate?: unknown };

/** The instant the handoff opens, or null for a gift or swap (no wait) and for a request without a start date. The agreed (counter) start wins. */
export function handoffOpensAt(request: HandoffTimingRequest): Date | null {
  if (request.requestType !== "BORROW" && request.requestType !== "RENT") return null;
  return depositOpensAt(request.counterStartDate || request.startDate);
}

/** True when the handoff cannot happen yet. */
export function handoffNotYetOpen(request: HandoffTimingRequest, now: Date = new Date()): boolean {
  const opensAt = handoffOpensAt(request);
  return !!opensAt && now.getTime() < opensAt.getTime();
}

/** "Handoff opens Dec 7." */
export function handoffNotOpenMessage(opensAt: Date): string {
  return `Handoff opens ${formatDepositOpensDay(opensAt)}.`;
}
