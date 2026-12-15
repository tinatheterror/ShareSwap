import { formatMoney } from "./deposit-copy";

// The sentence the apps show after a BORROW/RENT cancel succeeds. The server writes it, so web and
// mobile say exactly the same thing, and it describes only what actually happened.

/** Where the deposit stood when the cancel went through. */
export type CancelDepositState = "none" | "in_person" | "unpaid" | "authorized" | "charged";

export interface CancelMessageInput {
  /** Who cancelled. The owner's message describes the borrower's money. */
  role: "requester" | "owner";
  depositState: CancelDepositState;
  depositAmount: number | null;
  /** Dollars Stripe reported refunding; null when none was refunded or the amount is unknown. */
  platformFeeRefunded: number | null;
  rentalRefunded: number | null;
  /** True when a refund of that kind happened even though the amount is not known. */
  platformFeeRefundedUnknownAmount?: boolean;
  rentalRefundedUnknownAmount?: boolean;
  /** The processing fee the requester forfeited (it stays with the charge); null or undefined when everything was refunded. */
  processingFeeKept?: number | null;
  /** RENT or BORROW: the owner's message names the renter or the borrower. */
  requestType?: string | null;
}

/** "renter" for a rental, "borrower" for everything else. */
export const requesterNoun = (requestType?: string | null) => (requestType === "RENT" ? "renter" : "borrower");

export const REQUEST_ALREADY_CANCELLED_MESSAGE = "This request was already cancelled.";
export const CANCEL_REFUND_TIMING = "Refunds can take 5–10 days to appear on your statement.";

export function composeCancelMessage(input: CancelMessageInput): string {
  const owner = input.role === "owner";
  const who = owner ? `The ${requesterNoun(input.requestType)}'s` : "Your";
  const parts: string[] = ["Request cancelled."];
  const amount = (value: number | null) => (value === null ? "" : `${formatMoney(value)} `);
  let cardRefund = false;

  switch (input.depositState) {
    case "authorized":
      parts.push(
        owner
          ? `${who} ${amount(input.depositAmount)}deposit hold was released.`
          : `${who} ${amount(input.depositAmount)}deposit hold was released. You were not charged.`,
      );
      break;
    case "charged":
      parts.push(`${who} ${amount(input.depositAmount)}refundable deposit was refunded to ${owner ? "their" : "your"} card.`);
      cardRefund = true;
      break;
    case "in_person":
      parts.push("No payment was involved.");
      break;
    case "unpaid":
      parts.push("Nothing was charged.");
      break;
    case "none":
      break;
  }

  const platformFee = input.platformFeeRefunded !== null || input.platformFeeRefundedUnknownAmount;
  const rental = input.rentalRefunded !== null || input.rentalRefundedUnknownAmount;
  if (rental) {
    parts.push(`${who} ${amount(input.rentalRefunded)}rental payment was refunded.`);
    cardRefund = true;
  }
  if (platformFee) {
    parts.push(`${who} ${amount(input.platformFeeRefunded)}platform fee was refunded.`);
    cardRefund = true;
  }
  if (cardRefund && !owner) parts.push(CANCEL_REFUND_TIMING);
  if (input.processingFeeKept && input.processingFeeKept > 0) {
    parts.push(`The ${formatMoney(input.processingFeeKept)} processing fee is not refunded.`);
  }
  return parts.join(" ");
}

export interface RenterRefundInput {
  /** What went back to the card, in dollars. undefined: not refunded. null: refunded, amount unknown. */
  rentalFee?: number | null;
  deposit?: number | null;
  platformFee?: number | null;
  processingFee?: number | null;
  /** The processing fee the requester forfeited by cancelling themselves. */
  processingFeeKept?: number | null;
  /** The deposit was only a hold, and it was released (nothing was charged for it). */
  depositHoldReleased?: boolean;
  depositHoldAmount?: number | null;
}

/**
 * The banner the renter or borrower sees after a cancel that refunded their card, from what was really refunded:
 * "Request cancelled. Your $20 rental fee, $42 deposit and $2.75 processing fee were refunded to your card. It may take 5–10 business days to appear."
 * Null when nothing went back to the card (no payment, an in-person deposit, or only a released hold).
 */
export function renterRefundBanner(input: RenterRefundInput): string | null {
  const lines: [string, number | null | undefined][] = [
    ["rental fee", input.rentalFee], ["deposit", input.deposit], ["processing fee", input.processingFee], ["platform fee", input.platformFee],
  ];
  const refunded = lines.filter(([, amount]) => amount !== undefined);
  if (refunded.length === 0) return null;
  const named = refunded.map(([what, amount]) => (amount === null || amount === undefined ? what : `${formatMoney(amount)} ${what}`));
  const list = named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}` : named[0];
  const parts = ["Request cancelled.", `Your ${list} ${named.length > 1 ? "were" : "was"} refunded to your card.`];
  if (input.depositHoldReleased) parts.push(`Your ${input.depositHoldAmount == null ? "" : `${formatMoney(input.depositHoldAmount)} `}deposit hold was released. You were not charged.`);
  if (input.processingFeeKept && input.processingFeeKept > 0) parts.push(`The ${formatMoney(input.processingFeeKept)} processing fee is not refunded.`);
  parts.push("It may take 5–10 business days to appear.");
  return parts.join(" ");
}
