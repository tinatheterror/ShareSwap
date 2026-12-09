import { formatMoney } from "./deposit-copy";
import { formatHandoffCutoffSentence, timezoneForRequest } from "./request-dates";

/**
 * The last moment an owner can open a claim on a deposit HOLD: 24 hours before the hold's capture_before (the expiry Stripe gives the hold,
 * about a week after it is placed). A claim captures the deposit, and a capture needs time before the hold lapses. After that the hold is
 * released and the owner is not covered. A charged deposit (a borrow of 4 days or more, any rental) is money already taken: no such deadline.
 */
export const HOLD_CLAIM_BUFFER_HOURS = 24;

type HoldRequest = {
  depositMode?: string | null;
  depositStatus?: string | null;
  depositAuthorizationExpiresAt?: Date | string | null;
  trustDepositAmount?: string | number | null;
};

export function holdClaimDeadline(request: HoldRequest): Date | null {
  if (request.depositMode !== "authorization" || !request.depositAuthorizationExpiresAt) return null;
  const captureBefore = new Date(request.depositAuthorizationExpiresAt);
  if (Number.isNaN(captureBefore.getTime())) return null;
  return new Date(captureBefore.getTime() - HOLD_CLAIM_BUFFER_HOURS * 3_600_000);
}

export type HoldClaimState =
  | { kind: "none" }                          // not a hold, no expiry known, a claim is open, or the deposit is already charged: keep the current wording
  | { kind: "claimable"; deadline: Date }     // the hold is active, no claim is open and the deadline has not passed
  | { kind: "deadline_passed"; deadline: Date } // the hold is still on the card but too close to expiring to capture
  | { kind: "released" };                     // the hold has been released or has lapsed

const ACTIVE_HOLD_STATUSES = ["authorized", "held", "disputed"];
const RELEASED_STATUSES = ["released", "EXPIRED_UNSECURED"];

export function holdClaimState(request: HoldRequest, now: Date, hasOpenClaim: boolean): HoldClaimState {
  if (request.depositMode !== "authorization") return { kind: "none" };
  const status = request.depositStatus || "";
  if (RELEASED_STATUSES.includes(status)) return { kind: "released" };
  if (hasOpenClaim) return { kind: "none" };
  const deadline = holdClaimDeadline(request);
  if (!deadline || !ACTIVE_HOLD_STATUSES.includes(status)) return { kind: "none" };
  return now.getTime() > deadline.getTime() ? { kind: "deadline_passed", deadline } : { kind: "claimable", deadline };
}

/** "Oct 4 at 11:59 PM", Vancouver time. */
export const formatClaimDeadline = (deadline: Date) => formatHandoffCutoffSentence(deadline, timezoneForRequest());

export const holdClaimDeadlinePassedMessage = (deadline: Date) =>
  `The deadline to open a claim on this deposit hold passed on ${formatClaimDeadline(deadline)}. The hold is released and can no longer be charged.`;

const q = (name: string) => `"${name}"`;

/** The stage wording the owner got before holds, split into the part about the item and the part inviting a claim (dropped for a hold). */
const OWNER_STAGE: Record<string, { stem: (name: string) => string; invite: string }> = {
  RETURN_DUE: { stem: (n) => `${q(n)} is due for return.`, invite: "" },
  OVERDUE_GRACE: { stem: (n) => `${q(n)} has not yet been returned.`, invite: "You may now open a non-return claim." },
  OVERDUE: { stem: (n) => `${q(n)} remains overdue.`, invite: "" },
  SERIOUSLY_OVERDUE: { stem: (n) => `${q(n)} is significantly overdue; you may report an issue.`, invite: "" },
  NON_RETURN_REVIEW: { stem: (n) => `${q(n)} has not been returned.`, invite: "You can open a claim to be compensated." },
};

/** The owner's stage notification for a borrow, with the deposit hold's claim deadline worked in. Anything but a hold keeps `current`. */
export function ownerStageMessage(stage: string, itemName: string, current: string, state: HoldClaimState, deposit: string | number | null | undefined): string {
  const copy = OWNER_STAGE[stage];
  if (!copy || state.kind === "none") return current;
  const stem = copy.stem(itemName);
  if (state.kind === "released") return `${stem} The deposit has been released.`;
  if (state.kind === "deadline_passed") return `${stem} The deadline to open a claim has passed.`;
  const by = formatClaimDeadline(state.deadline);
  if (stage === "OVERDUE_GRACE") {
    return `${q(itemName)} hasn't been returned. Open a claim by ${by} to be covered by the ${formatMoney(deposit)} deposit. After that, the deposit is released and you won't be covered.`;
  }
  return `${stem} Open a claim by ${by} to be covered.`;
}

/** The owner's daily escalation for a borrow: the existing sentence plus the hold's claim state. */
export function ownerEscalationMessage(current: string, state: HoldClaimState): string {
  if (state.kind === "claimable") return `${current} Open a claim by ${formatClaimDeadline(state.deadline)} to be covered.`;
  if (state.kind === "released") return `${current} The deposit has been released.`;
  if (state.kind === "deadline_passed") return `${current} The deadline to open a claim has passed.`;
  return current;
}
