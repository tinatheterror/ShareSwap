import { calendarDaysLate } from "./request-dates";

/** Central platform defaults. Callers may overlay an item/category policy. */
export const OVERDUE_POLICY = {
  graceHours: 24,
  overdueHours: 72,
  seriousOverdueHours: 7 * 24,
  nonReturnReviewHours: 15 * 24,
  borrowerResponseHours: 48,
  // No claim-review buffer: opening a claim captures the deposit, so review is
  // not constrained by the authorization window.
  claimDecisionBufferHours: 0,
  CAPTURE_OPERATION_SAFETY_BUFFER_MINUTES: 15,
  maxExtensionDays: 3,
  BORROW_RESTRICTION_DAYS: 7,
  SERIOUS_OVERDUE_DAYS: 15,
} as const;

export type OverdueStage =
  | "ACTIVE" | "RETURN_DUE" | "OVERDUE_GRACE" | "OVERDUE"
  | "SERIOUSLY_OVERDUE" | "NON_RETURN_REVIEW" | "RETURNED_PENDING_REVIEW";

export type OverduePolicyInput = {
  requestType?: string | null; durationDays?: number; category?: string | null;
  itemValue?: number; overrides?: Partial<typeof OVERDUE_POLICY>;
};

export function policyFor(input: OverduePolicyInput = {}) {
  // Short, high-value rentals get earlier human review, not earlier capture.
  const highValue = (input.itemValue || 0) >= 1000;
  const shortRental = input.requestType === "RENT" && (input.durationDays || 0) <= 2;
  return { ...OVERDUE_POLICY, ...(highValue || shortRental ? { seriousOverdueHours: 5 * 24 } : {}), ...input.overrides };
}

export function overdueStageAt(deadline: Date | null | undefined, now: Date, input?: OverduePolicyInput): OverdueStage {
  if (!deadline || now < deadline) return "ACTIVE";
  const hours = (now.getTime() - deadline.getTime()) / 3_600_000;
  const p = policyFor(input);
  if (hours >= p.nonReturnReviewHours) return "NON_RETURN_REVIEW";
  if (hours >= p.seriousOverdueHours) return "SERIOUSLY_OVERDUE";
  if (hours >= p.overdueHours) return "OVERDUE";
  if (hours >= p.graceHours) return "OVERDUE_GRACE";
  return "RETURN_DUE";
}

const OVERDUE_CLAIM_STAGES: readonly string[] = ["OVERDUE_GRACE", "OVERDUE", "SERIOUSLY_OVERDUE", "NON_RETURN_REVIEW"];

/**
 * Owners may open a claim once the item is 24+ hours overdue; damage/missing claims are also allowed after a return. On a deposit HOLD
 * (`hold`) a claim may be opened earlier, as soon as the return deadline has passed (RETURN_DUE): the hold only lasts about a week, so the
 * owner cannot be made to wait a day for it.
 */
export function claimAllowedAtStage(claimType: string, stage: string | null | undefined, options: { hold?: boolean } = {}): boolean {
  const s = stage || "";
  if (OVERDUE_CLAIM_STAGES.includes(s)) return true;
  if (options.hold && s === "RETURN_DUE") return true;
  return !["non_return", "lost"].includes(claimType) && s === "RETURNED_PENDING_REVIEW";
}

export type OverdueLevel = "on_time" | "overdue" | "restricted" | "serious";
/** Calendar days past the due day, both read in the request's zone (see calendarDaysLate). */
export function daysOverdueAgainstDueDate(now: Date, dueDate: Date | string | null | undefined, timeZone: string) {
  return calendarDaysLate(dueDate, now, timeZone);
}
export function overdueLevel(days: number): OverdueLevel {
  return days >= OVERDUE_POLICY.SERIOUS_OVERDUE_DAYS ? "serious" : days >= OVERDUE_POLICY.BORROW_RESTRICTION_DAYS ? "restricted" : days > 0 ? "overdue" : "on_time";
}
export const isBorrowingRestricted = (days: number) => days >= OVERDUE_POLICY.BORROW_RESTRICTION_DAYS;
export const isSeriousOverdue = (days: number) => days >= OVERDUE_POLICY.SERIOUS_OVERDUE_DAYS;