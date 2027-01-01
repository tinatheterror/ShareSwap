/**
 * Security-deposit terminology helpers (pure, no React Native imports).
 *
 * Distinct states:
 *  - hold      temporary card authorization, NOT charged
 *  - charged   captured because a claim was opened (real charge)
 *  - released  hold released without ever being charged
 *  - resolved  claim resolved after a charge (charged / refunded / retained)
 */

import { formatMoney } from "./money";
import { holdsEnabled } from "./holdsFlag";

export type DepositPhase = "none" | "hold" | "charged" | "released" | "resolved";

export interface DepositLike {
  mode?: string | null;
  status?: string | null;
  amount?: number | string | null;
  /** The currency the request was charged in; absent means the platform currency. */
  currency?: string | null;
  phase?: string | null;
  chargedAmount?: number | string | null;
  refundedAmount?: number | string | null;
  retainedAmount?: number | string | null;
  cardLast4?: string | null;
  cardBrand?: string | null;
}

export { formatMoney };

function num(v: number | string | null | undefined): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function cardSuffix(last4?: string | null): string {
  return last4 ? ` •••• ${last4}` : "";
}

/** Derive the phase, tolerating older backends that don't send `phase`. */
export function resolveDepositPhase(deposit: DepositLike | null | undefined): DepositPhase {
  if (!deposit) return "none";
  const p = deposit.phase;
  const refundable = deposit.mode === "refundable_charge";
  if (p === "none" || p === "hold" || p === "charged" || p === "released" || p === "resolved") {
    if (refundable && p === "hold") return "charged";
    return p;
  }
  switch (deposit.status) {
    case "authorized":
    case "held":
      return refundable ? "charged" : "hold";
    case "secured":
      return refundable ? "charged" : "hold";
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

export function depositPhaseLabel(phase: DepositPhase, refundable = false): string {
  switch (phase) {
    case "hold": return "Temporary hold";
    case "charged": return refundable ? "Refundable deposit charged" : "Charged (claim open)";
    case "released": return holdsEnabled() ? "Hold released" : "Deposit refunded";
    case "resolved": return "Claim resolved";
    default: return "No deposit";
  }
}

export function depositPhaseDescription(
  phase: DepositPhase,
  opts: { amount?: number | string | null; refundable?: boolean; chargedAmount?: number | string | null; currency?: string | null } = {},
): string {
  const amt = formatMoney(opts.amount, opts.currency);
  switch (phase) {
    case "hold":
      return `${amt} deposit hold. Not charged unless a claim is opened.`;
    case "charged":
      return opts.refundable
        ? `${amt} refundable deposit charge. Refunded after the item is returned in good condition.`
        : `${formatMoney(opts.chargedAmount ?? opts.amount, opts.currency)} charged because a claim was opened. It may be refunded depending on the outcome.`;
    case "released":
      return holdsEnabled() ? `${amt} deposit hold released. You were not charged.` : `${amt} deposit refunded to your card.`;
    case "resolved":
      return "The claim was resolved. See the refund and retained amounts below.";
    default:
      return "";
  }
}

/**
 * The deposit line on the request card in chat: just the amount, e.g. "Deposit: $105". What happened to the
 * deposit (hold placed, released, charged, ...) is told by the chat event stamps, not by the card.
 */
export function depositSummaryLine(deposit: DepositLike | null | undefined, fallbackAmount?: number | null): string | null {
  const amount = num(deposit?.amount) ?? fallbackAmount ?? null;
  return amount == null ? null : `Deposit: ${formatMoney(amount, deposit?.currency)}`;
}

/**
 * The deposit line on a BORROW card once the item is in progress or beyond: the method and the amount, e.g. "In-app Deposit: $5"
 * or "In-person Deposit: $5". Without an amount it is just "In-person Deposit".
 */
export function depositMethodSummaryLine(method: "in_app" | "in_person", amount: number | string | null | undefined, currency?: string | null): string {
  const label = method === "in_app" ? "In-app Deposit" : "In-person Deposit";
  const n = typeof amount === "string" ? (amount.trim() === "" ? null : Number(amount)) : amount ?? null;
  return n == null || !Number.isFinite(n) ? label : `${label}: ${formatMoney(n, currency)}`;
}

// ── Hold explainer constants / builders ─────────────────────────────────────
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

export const HOLD_NOT_A_CHARGE = "This is a deposit hold, not a charge.";
export const NOT_CHARGED_UNLESS_CLAIM = "Not charged unless a claim is opened.";
/** The line shown wherever a processing fee is charged (borrow and rental checkout); the server's consent text ends with the same sentence. */
export const PROCESSING_FEE_NOT_REFUNDABLE = "The processing fee isn't refundable if you cancel.";

/**
 * The one line on the borrow and rent confirm sheets (and their success views) when the deposit is a refundable charge (4+ days, and every rental).
 * Tapping the one button is the consent; the server's consent message is the same words. "Learn more" opens the FAQ deposit section.
 */
export const CHARGE_CONFIRM_LINE = "Charged now. Deposit refunded after return unless there's a claim. Fee isn't refunded if you cancel.";
/** The sub-line under the deposit row: a hold (under 5 days) or a charge (4+ days, and every rental). */
export const DEPOSIT_SUBLINE_HOLD = "Authorized hold, not charged";
export const DEPOSIT_SUBLINE_CHARGE = "Refundable charge";

/** The rental pay sheet (mobile and web): the notes under the security deposit and the processing fee, and the one line under the total. */
export const RENTAL_DEPOSIT_NOTE = "Refunded after a normal return";
export const RENTAL_FEE_NOTE = "Kept if you cancel";
export const RENTAL_CHARGED_NOW_LINE = "Charged now. Only the security deposit is refunded after a normal return.";
export const HOLD_COVERAGE_NOTE = "The hold covers your return date plus one extra day for return processing.";

export function holdTitle(amount: number | string | null | undefined, currency?: string | null): string {
  return `${formatMoney(amount, currency)} deposit hold`;
}
export function holdPendingNote(amount: number | string | null | undefined, currency?: string | null): string {
  return `${HOLD_NOT_A_CHARGE} Your card may show ${formatMoney(amount, currency)} as pending or temporarily unavailable.`;
}
export function holdReleaseExplainer(amount: number | string | null | undefined, currency?: string | null): string {
  return `After the item is returned normally, the ${formatMoney(amount, currency)} hold is released. If a claim is opened, the deposit may be charged while the claim is reviewed.`;
}
/** The one line under a deposit hold on the borrow and rent confirm sheets; "Learn more" opens the FAQ deposit section. */
export const HOLD_CONFIRM_LINE = "Not a charge. Released after return unless there's a claim.";
export function holdPlacedMessage(amount: number | string | null | undefined, currency?: string | null): string {
  return `Your ${formatMoney(amount, currency)} deposit hold is in place. You have not been charged. ${NOT_CHARGED_UNLESS_CLAIM}`;
}
export function holdReleasedMessage(amount: number | string | null | undefined, currency?: string | null): string {
  if (!holdsEnabled()) return `${formatMoney(amount, currency)} deposit refunded to your card.`;
  return `${formatMoney(amount, currency)} deposit hold released. You were not charged.`;
}
export const CANCEL_BOOKING_MESSAGE = "Your deposit hold will be released. You will not be charged.";

/** In-person borrow deposit reminders: the owner collects, the borrower hands over, before the handoff code. `amount` is the agreed (post-discount) trust deposit. */
export function inPersonDepositReminder(role: "owner" | "borrower", amount?: number | string | null): string {
  const n = amount == null || amount === "" ? NaN : Number(amount);
  const dep = Number.isFinite(n) ? `${formatMoney(n)} deposit` : "deposit";
  return role === "owner"
    ? `💵 Get the ${dep} first, then share the Pickup PIN.`
    : `💵 Give the owner the ${dep}, then ask for the Pickup PIN.`;
}

// ── Claim copy ──────────────────────────────────────────────────────────────
/** The one word chat claim stamps and cards use for a deposit, borrow or rental alike ("Deposit held", "the deposit was retained"). */
export function depositTerm(capitalized = true): string {
  return capitalized ? "Deposit" : "deposit";
}

export function claimOpenedBorrowerCopy(p: { amount: number | string | null | undefined; cardLast4?: string | null; mode?: string | null; currency?: string | null }) {
  // A hold is charged when a claim opens; a refundable charge was already charged, so it is held.
  const held = p.mode === "refundable_charge";
  return {
    eyebrow: "Claim opened",
    title: `${depositTerm()} ${held ? "held" : "charged"}`,
    body: held
      ? `${formatMoney(p.amount, p.currency)} is held while the claim is reviewed.`
      : `${formatMoney(p.amount, p.currency)} has been charged to your card${cardSuffix(p.cardLast4)}.`,
    detail: held
      ? "Your deposit was already charged. It stays held while the claim is reviewed."
      : "Your deposit hold was charged while the claim is reviewed.",
    footer: "If the claim is resolved in your favor, the charged amount will be refunded.",
  };
}

export function claimOpenedOwnerLine(_amount?: number | string | null, mode?: string | null): string {
  return mode === "refundable_charge"
    ? "Claim opened. Deposit held while it’s reviewed."
    : "Claim opened. Deposit charged while it’s reviewed.";
}

export const CLAIM_REVIEW_TOP = {
  heading: depositTerm(),
  whyTitle: "Why was I charged?",
  whyBody: `A claim was opened for this transaction, so your ${depositTerm(false)} hold was charged.`,
  nextTitle: "What happens next?",
  nextBody: "Your claim will be reviewed. If you are found responsible, some or all of the charge may be kept. If you are not responsible, the applicable amount will be refunded.",
};
export function claimReviewChargedLabel(amount: number | string | null | undefined, currency?: string | null): string {
  return `${formatMoney(amount, currency)} charged`;
}

export type ClaimOutcome = "refunded_full" | "refunded_partial" | "retained_full";

export function deriveClaimOutcome(charged: number, refunded: number, retained: number): ClaimOutcome {
  if (retained <= 0 && refunded > 0) return "refunded_full";
  if (refunded <= 0 && retained > 0) return "retained_full";
  if (refunded > 0 && retained > 0) return "refunded_partial";
  return "refunded_full";
}

export function claimResolvedBorrowerCopy(p: {
  chargedAmount: number | string | null | undefined;
  refundedAmount: number | string | null | undefined;
  retainedAmount: number | string | null | undefined;
  cardLast4?: string | null;
  outcome?: string | null;
  currency?: string | null;
}) {
  const money = (value: number | string | null | undefined) => formatMoney(value, p.currency);
  const charged = num(p.chargedAmount) ?? 0;
  const refunded = num(p.refundedAmount) ?? 0;
  const retained = num(p.retainedAmount) ?? Math.max(0, charged - refunded);
  const outcome = (p.outcome as ClaimOutcome | null | undefined) ?? deriveClaimOutcome(charged, refunded, retained);
  const rows = [
    { label: "Charged", value: money(charged) },
    { label: "Refunded", value: money(refunded) },
    { label: "Retained", value: money(retained) },
  ];
  if (outcome === "retained_full" || (outcome === "refunded_partial" && false)) {
    return {
      eyebrow: "Claim resolved",
      title: `${depositTerm()} retained`,
      body: `${money(retained)} of your ${money(charged)} ${depositTerm(false)} was retained based on the claim outcome.`,
      detail: "",
      rows,
    };
  }
  if (outcome === "refunded_partial") {
    return {
      eyebrow: "Claim resolved",
      title: `${depositTerm()} partly refunded`,
      body: `${money(refunded)} refunded to your card${cardSuffix(p.cardLast4)}.`,
      detail: `${money(retained)} retained based on the claim outcome. The ${depositTerm(false)} was previously charged because a claim was opened.`,
      rows,
    };
  }
  return {
    eyebrow: "Claim resolved",
    title: `${depositTerm()} refunded`,
    body: `${money(refunded)} refunded to your card${cardSuffix(p.cardLast4)}.`,
    detail: `The ${depositTerm(false)} was previously charged because a claim was opened. The applicable amount has now been refunded.`,
    rows,
  };
}

/** What the claim-resolved chat card shows: the server's own stamp text, never a client-built "Retained" line. */
export function claimResolvedCardView(p: { content: string; outcome?: string | null; isOwnerView: boolean }) {
  const awarded = p.outcome === "awarded_full" || p.outcome === "retained_full";
  return {
    body: p.content,
    detail: !p.isOwnerView && p.outcome !== "hold_released" ? `The ${depositTerm(false)} was previously charged because a claim was opened.` : "",
    tone: p.isOwnerView ? ("owner" as const) : awarded ? ("awarded" as const) : ("refunded" as const),
  };
}

export function claimResolvedOwnerLine(refunded: number | string | null | undefined, awarded: number | string | null | undefined, currency?: string | null): string {
  const parts = ["Claim resolved"];
  if (Number(refunded) > 0) parts.push(`${formatMoney(refunded, currency)} refunded`);
  if (Number(awarded) > 0) parts.push(`${formatMoney(awarded, currency)} awarded to owner`);
  return parts.join(" · ");
}

// ── Chat event stamps ───────────────────────────────────────────────────────
/**
 * What a refund stamp says came back, for the borrower or renter: the deposit alone, with the processing fee, with the rental fee, or all three.
 * (An owner cancelling, a block or an expiry refunds the processing fee too; a renter cancelling a paid rental before the handoff keeps it.)
 */
const refundedWhat = (processingFeeRefunded?: boolean, rentalFeeRefunded?: boolean) =>
  rentalFeeRefunded
    ? (processingFeeRefunded ? "Rental fee, deposit and processing fee refunded." : "Rental fee and deposit refunded.")
    : (processingFeeRefunded ? "Deposit and processing fee refunded." : "Deposit refunded.");

/**
 * The "Return complete" chat event. It is saved once (text "✅ Return complete.", metadata.returnDeposit "refunded" | "in_person" | "none") and each
 * person sees their own wording. It never says anything about the item's condition. An older message without the metadata shows its saved text.
 */
export function returnCompleteStamp(returnDeposit: unknown, isOwnerView: boolean): string {
  if (returnDeposit === "refunded") {
    return isOwnerView ? "✅ Return complete. The deposit was refunded to the borrower." : "✅ Return complete. Your deposit was refunded. It may take 5–10 business days to show on your card.";
  }
  if (returnDeposit === "in_person") {
    return isOwnerView ? "✅ Return complete. Give the deposit back if you haven't already." : "✅ Return complete. Get your deposit back from the owner if you haven't already.";
  }
  return "✅ Return complete.";
}

/** The chat stamp for a released deposit: a hold released, or a refundable charge refunded. No amount is shown. */
export function depositReleasedStamp(meta: { depositMode?: string | null; amount?: number | string | null; processingFeeRefunded?: boolean; rentalFeeRefunded?: boolean } | null | undefined, isOwnerView = false): string {
  // The card timing is about the borrower's card: the owner never sees it, whoever cancelled, nor any mention of the processing fee. The owner
  // of a paid rental sees "Rental fee and deposit refunded."; a borrow says "Deposit refunded."
  if (meta?.depositMode !== "refundable_charge") return "✅ Deposit hold released. You weren’t charged.";
  if (isOwnerView) return meta?.rentalFeeRefunded ? "✅ Rental fee and deposit refunded." : "✅ Deposit refunded.";
  return `✅ ${refundedWhat(meta?.processingFeeRefunded, meta?.rentalFeeRefunded)} It may take 5–10 business days to show on your card.`;
}

export function depositConfirmedStamp(meta?: { mode?: string | null; depositMode?: string | null } | null): string {
  const mode = meta?.mode ?? meta?.depositMode;
  return mode === "refundable_charge" ? "🔒 Deposit charged. Refunded after the item is returned." : "🔒 Deposit hold authorized. It’s only charged if a claim is opened.";
}

// ── Notifications ───────────────────────────────────────────────────────────
export type DepositNotifKind = "charged" | "refunded" | "retained" | "released" | "hold" | null;

export function depositNotificationKind(type: string): DepositNotifKind {
  switch (type) {
    case "security_deposit_charged":
    case "security_claim_opened_owner":
      return "charged";
    case "security_deposit_refunded":
      return "refunded";
    case "security_deposit_retained":
      return "retained";
    case "deposit_hold_released":
    case "security_deposit_released":
      return "released";
    default:
      return null;
  }
}

export const DEPOSIT_HOLD_FAILURE_NOTE = "No deposit hold was placed and your deposit was not charged.";
/** The second line under a card error. With holds off every in-app deposit is a charge, so there is no hold to mention. */
export const DEPOSIT_CHARGE_FAILURE_NOTE = "You weren't charged.";
export function depositFailureNote(): string {
  return holdsEnabled() ? DEPOSIT_HOLD_FAILURE_NOTE : DEPOSIT_CHARGE_FAILURE_NOTE;
}
/** The line on the confirm-your-borrow sheet for a refundable charge. */
export const BORROW_CHARGE_CONFIRM_NOTE = CHARGE_CONFIRM_LINE;

export const REFUNDABLE_CHARGE_NOTE =
  "This is a real, refundable charge (not a deposit hold). It is refunded after the item is returned in good condition.";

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
