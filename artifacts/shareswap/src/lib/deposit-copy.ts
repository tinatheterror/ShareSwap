/**
 * Security-deposit terminology helpers (web).
 *
 * Distinguishes four states that must never be conflated:
 *  - hold      temporary card authorization, NOT charged
 *  - charged   captured because a claim was opened (real charge)
 *  - released  hold released without ever being charged
 *  - resolved  claim resolved after a charge (charged / refunded / retained)
 */

export type DepositPhase = "none" | "hold" | "charged" | "released" | "resolved";

import { formatMoney } from "./money";
import { holdsEnabled } from "@/lib/holds-flag";

export { formatMoney };

export function toAmount(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : parseFloat(String(value));
  return Number.isFinite(n) ? n : null;
}

export interface DepositLike {
  mode?: string | null;
  status?: string | null;
  amount?: string | number | null;
  /** The currency the request was charged in; absent means the platform currency. */
  currency?: string | null;
  phase?: DepositPhase | string | null;
  chargedAmount?: number | string | null;
  refundedAmount?: number | string | null;
  retainedAmount?: number | string | null;
  cardLast4?: string | null;
  cardBrand?: string | null;
}

const VALID_PHASES: DepositPhase[] = ["none", "hold", "charged", "released", "resolved"];

/** Derive a phase from a legacy depositStatus when the backend does not send `phase`. */
export function phaseFromStatus(status: string | null | undefined): DepositPhase {
  switch ((status ?? "").toLowerCase()) {
    case "authorized":
    case "held":
      return "hold";
    case "captured":
      return "charged";
    case "released":
      return "released";
    case "settled":
      return "resolved";
    default:
      return "none";
  }
}

/** Resolve the effective deposit phase, tolerating a backend that has not shipped `phase` yet. */
export function resolveDepositPhase(deposit: DepositLike | null | undefined): DepositPhase {
  if (!deposit) return "none";
  if (deposit.mode === "refundable_charge" && (deposit.status === "secured" || deposit.status === "captured")) {
    return "charged";
  }
  if (deposit.phase && (VALID_PHASES as string[]).includes(deposit.phase)) {
    return deposit.phase as DepositPhase;
  }
  return phaseFromStatus(deposit.status);
}

/** A claim still being worked (the same statuses the owner's "open a claim" button treats as active). */
export function isOpenClaimStatus(status: string | null | undefined): boolean {
  return !!status && !["REJECTED", "SETTLED"].includes(status);
}

/**
 * The server stamps "returned, pending review" on every completed return. The banner only matters while something
 * can still happen: a claim is open or the deposit is still held. Otherwise a clean return shows no banner.
 */
export function returnReviewSettled(opts: { stage?: string | null; claimStatuses: (string | null | undefined)[]; deposit: DepositLike | null | undefined }): boolean {
  if (opts.stage !== "RETURNED_PENDING_REVIEW") return false;
  if (opts.claimStatuses.some(isOpenClaimStatus)) return false;
  const phase = resolveDepositPhase(opts.deposit);
  return phase === "released" || phase === "none" || phase === "resolved";
}

/** The return deadline means nothing once the item is back. */
export function showReturnDeadline(stage: string | null | undefined): boolean {
  return stage !== "RETURNED_PENDING_REVIEW";
}

/** In-person borrow deposit reminders: the owner collects, the borrower hands over, before the handoff code. `amount` is the agreed (post-discount) trust deposit. */
export function inPersonDepositReminder(role: "owner" | "borrower", amount?: number | string | null): string {
  const n = amount == null || amount === "" ? NaN : Number(amount);
  const dep = Number.isFinite(n) ? `${formatMoney(n)} deposit` : "deposit";
  return role === "owner"
    ? `💵 Get the ${dep} first, then share the Pickup PIN.`
    : `💵 Give the owner the ${dep}, then ask for the Pickup PIN.`;
}

/** The one word chat claim stamps and cards use for a deposit, borrow or rental alike ("Deposit held", "the deposit was retained"). */
export function depositTerm(capitalized = true): string {
  return capitalized ? "Deposit" : "deposit";
}

export function isRefundableChargeMode(mode: string | null | undefined): boolean {
  return mode === "refundable_charge";
}

/** The one line under a deposit hold on the borrow and rent confirm modals; "Learn more" links to the FAQ deposit section. */
export const HOLD_CONFIRM_LINE = "Not a charge. Released after return unless there's a claim.";
/** "Dec 7": the day the Pay deposit button opens for a deposit hold (12:00 AM Vancouver time the day before the start), as the greyed-out button shows it. */
export function depositOpensDayLabel(opensAtIso: string): string {
  // Vancouver has stayed on UTC-7 since March 2026. A phone or browser with older time zone rules would put a winter midnight on the day
  // before, so the offset is applied here instead of being looked up on the device.
  return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(Date.parse(opensAtIso) - 7 * 3_600_000));
}

/**
 * The borrower's Pay deposit button. A borrow with a deposit HOLD can only be paid from 12:00 AM (Vancouver time) the day before it starts: until
 * then the button is greyed out and says when it opens ("Pay deposit (opens Dec 7)"); once open it reads "Pay deposit". The server sends
 * depositOpensAt (only for a hold) and depositNotYetOpen. Any other deposit can be paid at once (`chargedLabel` is its existing label).
 */
export function payDepositButton(
  request: { depositOpensAt?: string | null; depositNotYetOpen?: boolean },
  chargedLabel: string = "Pay deposit",
): { label: string; disabled: boolean } {
  if (!request.depositOpensAt) return { label: chargedLabel, disabled: false };
  if (request.depositNotYetOpen) return { label: `Pay deposit (opens ${depositOpensDayLabel(request.depositOpensAt)})`, disabled: true };
  return { label: "Pay deposit", disabled: false };
}

/** What the owner sees in place of the handoff code until the borrower's deposit hold is placed. */
export const OWNER_CODE_WAITING_FOR_HOLD = "Waiting for the borrower to place their deposit hold.";

/** A deposit hold that fails because the card's bank wants extra verification (3D Secure). */
export const CARD_VERIFICATION_REQUIRED_CODE = "CARD_VERIFICATION_REQUIRED";
export const CARD_VERIFICATION_MESSAGE = "Your bank needs extra verification for this card. Try a different card.";

export const HOLD_EXPLAINER_SHORT = "This is a deposit hold, not a charge.";
export const NOT_CHARGED_UNLESS_CLAIM = "Not charged unless a claim is opened.";
/** The line shown wherever a processing fee is charged (borrow and rental checkout); the server's consent text ends with the same sentence. */
/** The second line under a declined card on a charged deposit. */
export const DEPOSIT_CHARGE_FAILURE_NOTE = "You weren't charged.";

export const PROCESSING_FEE_NOT_REFUNDABLE = "The processing fee isn't refundable if you cancel.";

/**
 * The one line on the borrow and rent confirm modals (and their success views) when the deposit is a refundable charge (4+ days, and every rental).
 * Tapping the one button is the consent; the server's consent message is the same words. "Learn more" links to the FAQ deposit section.
 */
export const CHARGE_CONFIRM_LINE = "Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.";
/** The sub-line under the deposit row: a hold (under 5 days) or a charge (4+ days, and every rental). */
export const DEPOSIT_SUBLINE_HOLD = "Authorized hold, not charged";
export const DEPOSIT_SUBLINE_CHARGE = "Refundable charge";

/** The rental pay sheet (mobile and web): the notes under the security deposit and the processing fee, and the one line under the total. */
export const RENTAL_DEPOSIT_NOTE = "Refunded after a normal return";
export const RENTAL_FEE_NOTE = "Kept if you cancel";
export const RENTAL_CHARGED_NOW_LINE = "Charged now. Only the security deposit is refunded after a normal return.";

export function holdPendingNotice(amount: number | string | null | undefined, currency?: string | null): string {
  return `This is a deposit hold, not a charge. Your card may show ${formatMoney(amount, currency)} as pending or temporarily unavailable.`;
}

export function holdReleaseExplainer(amount: number | string | null | undefined, currency?: string | null): string {
  const a = formatMoney(amount, currency);
  return `After the item is returned normally, the ${a} hold is released. If a claim is opened, the deposit may be charged while the claim is reviewed.`;
}

export function temporaryHoldLabel(amount: number | string | null | undefined, currency?: string | null): string {
  return `${formatMoney(amount, currency)} deposit hold`;
}

export const HOLD_COVERAGE_NOTE =
  "The hold covers your scheduled return date plus one extra day for return processing.";

/** The line on the confirm-your-borrow sheet for a refundable charge. */
export const BORROW_CHARGE_CONFIRM_NOTE = CHARGE_CONFIRM_LINE;

export const REFUNDABLE_CHARGE_NOTE =
  "This is a real, refundable charge (not a deposit hold). It is refunded after the item is returned safely unless a claim is opened.";

export function holdReleasedTitle(): string {
  return holdsEnabled() ? "Deposit hold released" : "Deposit refunded";
}

export function holdReleasedBody(amount: number | string | null | undefined, currency?: string | null): string {
  if (!holdsEnabled()) return `${formatMoney(amount, currency)} deposit refunded to your card.`; // holds are off: it was a charge
  return `${formatMoney(amount, currency)} deposit hold released. You were not charged.`;
}

export function cardSuffix(cardLast4?: string | null): string {
  return cardLast4 ? ` ${"••••"} ${cardLast4}` : "";
}

export function cardPhrase(cardLast4?: string | null): string {
  return cardLast4 ? `your card${cardSuffix(cardLast4)}` : "your card";
}

/* ---------- Phase label / description ---------- */

export interface PhaseCopy {
  label: string;
  description: string;
  tone: "neutral" | "hold" | "charged" | "released" | "resolved";
}

export function depositPhaseCopy(deposit: DepositLike | null | undefined, opts?: { viewer?: "borrower" | "owner" }): PhaseCopy {
  const viewer = opts?.viewer ?? "borrower";
  const phase = resolveDepositPhase(deposit);
  const amount = toAmount(deposit?.chargedAmount) ?? toAmount(deposit?.amount);
  const amt = formatMoney(amount, deposit?.currency);
  const refundable = isRefundableChargeMode(deposit?.mode);
  const who = viewer === "owner" ? "The borrower's" : "Your";
  switch (phase) {
    case "hold":
      return {
        label: "Temporary hold",
        description:
          viewer === "owner"
            ? `${amt} deposit hold on the borrower's card. Not charged unless a claim is opened.`
            : `${temporaryHoldLabel(amount, deposit?.currency)}. ${NOT_CHARGED_UNLESS_CLAIM}`,
        tone: "hold",
      };
    case "charged":
      if (refundable) {
        return {
          label: "Refundable deposit charged",
          description: `${who} ${amt} refundable deposit was charged. It is refunded after a safe return unless a claim is opened.`,
          tone: "charged",
        };
      }
      return {
        label: "Charged",
        description:
          viewer === "owner"
            ? `Claim under review. The borrower's ${amt} ${depositTerm(false)} has been charged.`
            : `${amt} charged because a claim was opened. It may be refunded depending on the claim outcome.`,
        tone: "charged",
      };
    case "released":
      return {
        label: holdsEnabled() ? "Hold released" : "Deposit refunded",
        description: holdReleasedBody(amount),
        tone: "released",
      };
    case "resolved": {
      const refunded = toAmount(deposit?.refundedAmount) ?? 0;
      const retained = toAmount(deposit?.retainedAmount) ?? 0;
      return {
        label: retained > 0 && refunded > 0 ? "Partly refunded" : retained > 0 ? "Retained" : "Refunded",
        description: claimResolvedSummary({ chargedAmount: amount, refundedAmount: refunded, retainedAmount: retained }),
        tone: "resolved",
      };
    }
    default:
      return { label: "No deposit", description: "", tone: "neutral" };
  }
}

/* ---------- Claim opened ---------- */

export const CLAIM_OPENED_TITLE = "Claim opened";

/** Claim opened, borrower view. A hold is charged when a claim opens; a refundable charge was already charged, so it is held. */
export function claimOpenedHeadline(mode?: string | null): string {
  return `${depositTerm()} ${isRefundableChargeMode(mode) ? "held" : "charged"}`;
}

export function claimOpenedChargedLine(amount: number | string | null | undefined, cardLast4?: string | null, mode?: string | null, currency?: string | null): string {
  return isRefundableChargeMode(mode)
    ? `${formatMoney(amount, currency)} is held while the claim is reviewed.`
    : `${formatMoney(amount, currency)} has been charged to your card${cardSuffix(cardLast4)}.`;
}

export function claimOpenedExplainer(mode?: string | null): string {
  return isRefundableChargeMode(mode)
    ? "Your deposit was already charged. It stays held while the claim is reviewed."
    : "Your deposit hold was charged while the claim is reviewed.";
}
export const CLAIM_OPENED_REFUND_NOTE =
  "If the claim is resolved in your favor, the charged amount will be refunded.";

export function claimOpenedOwnerLine(_amount?: number | string | null, mode?: string | null): string {
  return isRefundableChargeMode(mode)
    ? "Claim opened. Deposit held while it’s reviewed."
    : "Claim opened. Deposit charged while it’s reviewed.";
}

/* ---------- Claim review (borrower) ---------- */

export function claimReviewWhy(mode?: string | null): { title: string; body: string } {
  return isRefundableChargeMode(mode)
    ? { title: "Why is my deposit held?", body: "A claim was opened for this transaction, so your refundable deposit stays held while the claim is reviewed." }
    : { title: "Why was I charged?", body: `A claim was opened for this transaction, so your ${depositTerm(false)} hold was charged.` };
}
export const CLAIM_REVIEW_NEXT_TITLE = "What happens next?";
export const CLAIM_REVIEW_NEXT_BODY =
  "Your claim will be reviewed. If you are found responsible, some or all of the charge may be kept. If you are not responsible, the applicable amount will be refunded.";

/* ---------- Claim resolved ---------- */

export interface ClaimAmounts {
  chargedAmount?: number | string | null;
  refundedAmount?: number | string | null;
  retainedAmount?: number | string | null;
  /** The currency the request was charged in; absent means the platform currency. */
  currency?: string | null;
}

export type ClaimOutcome = "refunded_full" | "refunded_partial" | "retained_full";

export function claimOutcome(a: ClaimAmounts): ClaimOutcome {
  const refunded = toAmount(a.refundedAmount) ?? 0;
  const retained = toAmount(a.retainedAmount) ?? 0;
  if (refunded <= 0 && retained > 0) return "retained_full";
  if (retained > 0 && refunded > 0) return "refunded_partial";
  return "refunded_full";
}

export function claimResolvedTitle(outcome: ClaimOutcome): string {
  return outcome === "refunded_full"
    ? `${depositTerm()} refunded`
    : outcome === "refunded_partial"
      ? `${depositTerm()} partly refunded`
      : `${depositTerm()} retained`;
}

export function claimResolvedSummary(a: ClaimAmounts): string {
  const charged = toAmount(a.chargedAmount);
  const refunded = toAmount(a.refundedAmount) ?? 0;
  const retained = toAmount(a.retainedAmount) ?? 0;
  const outcome = claimOutcome(a);
  const money = (value: number | string | null | undefined) => formatMoney(value, a.currency);
  if (outcome === "refunded_full") return `${money(refunded || charged)} refunded.`;
  if (outcome === "refunded_partial") {
    return `${money(refunded)} refunded. ${money(retained)} retained based on the claim outcome.`;
  }
  return `${money(retained)} of the ${money(charged ?? retained)} ${depositTerm(false)} was retained based on the claim outcome.`;
}

/** Borrower: refund line, e.g. "$105 refunded to your card •••• 4242." */
export function claimRefundedLine(refunded: number | string | null | undefined, cardLast4?: string | null, currency?: string | null): string {
  return `${formatMoney(refunded, currency)} refunded to your card${cardSuffix(cardLast4)}.`;
}

export function claimRetainedLine(retained: number | string | null | undefined, currency?: string | null): string {
  return `${formatMoney(retained, currency)} retained based on the claim outcome.`;
}

export const CLAIM_RESOLVED_PREVIOUSLY_CHARGED =
  `The ${depositTerm(false)} was previously charged because a claim was opened.`;

export function claimResolvedOwnerLine(a: ClaimAmounts): string {
  const parts = ["Claim resolved"];
  if (Number(a.refundedAmount) > 0) parts.push(`${formatMoney(a.refundedAmount, a.currency)} refunded`);
  if (Number(a.retainedAmount) > 0) parts.push(`${formatMoney(a.retainedAmount, a.currency)} awarded to owner`);
  return parts.join(" · ");
}

/* ---------- Chat event stamps ---------- */

export const EVENT_ICONS = {
  claim_opened: "⚠️",
  claim_resolved: "⚖️",
  deposit_released: "🔓",
  deposit_confirmed: "🔒",
} as const;

/**
 * What a refund stamp says came back, for the borrower or renter: the deposit alone, with the processing fee, with the rental fee, or all three.
 * (An owner cancelling, a block or an expiry refunds the processing fee too; a renter cancelling a paid rental before the handoff keeps it.)
 */
const refundedWhat = (processingFeeRefunded?: boolean, rentalFeeRefunded?: boolean) =>
  rentalFeeRefunded
    ? (processingFeeRefunded ? "Rental fee, deposit and processing fee refunded." : "Rental fee and deposit refunded.")
    : (processingFeeRefunded ? "Deposit and processing fee refunded." : "Deposit refunded.");

/** The chat stamp for a released deposit: a hold released, or a refundable charge refunded. No amount is shown. */
export function depositReleasedStampLabel(opts: { depositMode?: string | null; amount?: number | string | null; isOwnerView?: boolean; processingFeeRefunded?: boolean; rentalFeeRefunded?: boolean }): string {
  // The card timing is about the borrower's card: the owner never sees it, whoever cancelled, nor any mention of the processing fee. The owner
  // of a paid rental sees "Rental fee and deposit refunded."; a borrow says "Deposit refunded."
  if (!isRefundableChargeMode(opts.depositMode)) return "✅ Deposit hold released. You weren’t charged.";
  if (opts.isOwnerView) return opts.rentalFeeRefunded ? "✅ Rental fee and deposit refunded." : "✅ Deposit refunded.";
  return `✅ ${refundedWhat(opts.processingFeeRefunded, opts.rentalFeeRefunded)} It may take 5–10 business days to show on your card.`;
}

export function depositConfirmedStampLabel(opts?: { mode?: string | null; refundable?: boolean }): string {
  return opts?.refundable || isRefundableChargeMode(opts?.mode)
    ? "🔒 Deposit charged. Refunded after the item is returned."
    : "🔒 Deposit hold authorized. It’s only charged if a claim is opened.";
}

/* ---------- Notifications ---------- */

export type DepositNotificationKind = "charged" | "refunded" | "retained" | "released" | "authorization_warning";

export function depositNotificationKind(type: string | null | undefined): DepositNotificationKind | null {
  switch (type) {
    case "security_deposit_charged":
    case "security_claim_opened_owner":
      return "charged";
    case "security_deposit_refunded":
      return "refunded";
    case "security_deposit_retained":
      return "retained";
    case "deposit_hold_released":
      return "released";
    default:
      return null;
  }
}

export const DEPOSIT_NOTIFICATION_TONE: Record<DepositNotificationKind, { bg: string; text: string }> = {
  charged: { bg: "bg-red-100", text: "text-red-600" },
  refunded: { bg: "bg-green-100", text: "text-green-600" },
  retained: { bg: "bg-orange-100", text: "text-orange-600" },
  released: { bg: "bg-blue-100", text: "text-blue-600" },
  authorization_warning: { bg: "bg-amber-100", text: "text-amber-600" },
};

/**
 * The "Return complete" chat event. It is saved once (text "✅ Return complete.", metadata.returnDeposit "refunded" | "in_person" | "none") and each
 * person sees their own wording. It never says anything about the item's condition. An older message without the metadata shows its saved text.
 */
export const RETURN_COMPLETE_EVENT = "return_complete";
export function returnCompleteLabel(returnDeposit: unknown, isOwnerView: boolean): string {
  if (returnDeposit === "refunded") {
    return isOwnerView ? "✅ Return complete. The deposit was refunded to the borrower." : "✅ Return complete. Your deposit was refunded. It may take 5–10 business days to show on your card.";
  }
  if (returnDeposit === "in_person") {
    return isOwnerView ? "✅ Return complete. Give the deposit back if you haven't already." : "✅ Return complete. Get your deposit back from the owner if you haven't already.";
  }
  return "✅ Return complete.";
}

/** The refund stamps of a paid rental (the renter cancelled before the handoff, or it was refunded in full). */
const RENTAL_REFUND_STAMPS = ["✅ Rental fee and deposit refunded.", "✅ Rental fee, deposit and processing fee refunded."];
const RETURN_REFUND_TIMING_SUFFIX = " It may take 5–10 business days to show on your card.";
/** A refund stamp ("Deposit refunded." after a return, a cancel or an expiry) is one chat message to both people. The card timing is about the borrower's card, so the owner (its sender) sees it without. */
export function returnStampForViewer(content: string, senderId: number | null | undefined, viewerId: number | null | undefined): string {
  const isRefundWithTiming = (content.startsWith("✅ Item returned in good condition. Deposit refunded.") || content.startsWith("✅ Deposit refunded.") || content.startsWith("✅ Deposit and processing fee refunded.") || RENTAL_REFUND_STAMPS.some((s) => content.startsWith(s))) && content.endsWith(RETURN_REFUND_TIMING_SUFFIX);
  if (!isRefundWithTiming || senderId == null || senderId !== viewerId) return content;
  // The owner sees no card timing, and no mention of the processing fee: "Rental fee and deposit refunded." for a rental, else "Deposit refunded."
  const body = content.slice(0, -RETURN_REFUND_TIMING_SUFFIX.length);
  if (RENTAL_REFUND_STAMPS.some((s) => body.startsWith(s))) return "✅ Rental fee and deposit refunded.";
  return body.replace("✅ Deposit and processing fee refunded.", "✅ Deposit refunded.");
}
