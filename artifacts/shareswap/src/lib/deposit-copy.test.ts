import { describe, expect, it, vi } from "vitest";
import {
  returnReviewSettled,
  showReturnDeadline,
  claimOpenedChargedLine,
  returnStampForViewer,
  claimOpenedExplainer,
  claimOpenedHeadline,
  claimReviewWhy,
  claimOpenedOwnerLine,
  claimOutcome,
  claimRefundedLine,
  claimResolvedOwnerLine,
  claimResolvedSummary,
  claimResolvedTitle,
  depositTerm,
  inPersonDepositReminder,
  CLAIM_RESOLVED_PREVIOUSLY_CHARGED,
  depositConfirmedStampLabel,
  depositReleasedStampLabel,
  depositNotificationKind,
  depositPhaseCopy,
  formatMoney,
  holdPendingNotice,
  holdReleaseExplainer,
  holdReleasedBody,
  phaseFromStatus,
  resolveDepositPhase,
} from "./deposit-copy";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holds-flag.ts). The flag-off behaviour is in holds-off.test.tsx.
vi.mock("@/lib/holds-flag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

describe("deposit-copy", () => {
  it("formats money", () => {
    expect(formatMoney(105)).toBe("$105");
    expect(formatMoney("75.5")).toBe("$75.50");
    expect(formatMoney(null)).toBe("$0");
  });

  it("says US$ only for a request still charged in USD", () => {
    expect(formatMoney(105, "usd")).toBe("US$105");
    expect(formatMoney(105, "cad")).toBe("$105");
    expect(holdReleasedBody(105, "usd")).toBe("US$105 deposit hold released. You were not charged.");
    expect(claimResolvedOwnerLine({ refundedAmount: 70, retainedAmount: 30, currency: "usd" })).toBe(
      "Claim resolved · US$70 refunded · US$30 awarded to owner",
    );
    expect(depositPhaseCopy({ phase: "hold", amount: 42, currency: "usd" }).description).toBe("US$42 deposit hold. Not charged unless a claim is opened.");
  });

  it("derives phase from legacy status", () => {
    expect(phaseFromStatus("authorized")).toBe("hold");
    expect(phaseFromStatus("held")).toBe("hold");
    expect(phaseFromStatus("captured")).toBe("charged");
    expect(phaseFromStatus("released")).toBe("released");
    expect(phaseFromStatus("settled")).toBe("resolved");
    expect(phaseFromStatus(undefined)).toBe("none");
  });

  it("prefers backend phase and treats refundable_charge as charged", () => {
    expect(resolveDepositPhase({ status: "authorized", phase: "charged" })).toBe("charged");
    expect(resolveDepositPhase({ status: "authorized" })).toBe("hold");
    expect(resolveDepositPhase({ mode: "refundable_charge", status: "secured", phase: "hold" })).toBe("charged");
    expect(depositPhaseCopy({ mode: "refundable_charge", status: "secured", amount: 50 }).label).toBe("Refundable deposit charged");
  });

  it("never calls a captured deposit held or a release a refund", () => {
    const charged = depositPhaseCopy({ status: "captured", amount: 105, chargedAmount: 105 });
    expect(charged.label).toBe("Charged");
    expect(charged.description).not.toMatch(/hold|held|secured/i);
    const released = depositPhaseCopy({ status: "released", amount: 105 });
    expect(released.label).toBe("Hold released");
    expect(released.description).not.toMatch(/refund/i);
    expect(released.description).toBe("$105 deposit hold released. You were not charged.");
  });

  it("holds copy", () => {
    expect(holdPendingNotice(105)).toContain("deposit hold, not a charge");
    expect(holdReleaseExplainer(105)).toContain("$105 hold is released");
    expect(holdReleasedBody(105)).toBe("$105 deposit hold released. You were not charged.");
  });

  it("claim opened copy depends on the deposit mode", () => {
    // Hold mode: the hold is charged while the claim is reviewed.
    expect(claimOpenedHeadline("authorization")).toBe("Deposit charged");
    expect(claimOpenedHeadline()).toBe("Deposit charged");
    expect(claimOpenedChargedLine(105, "4242", "authorization")).toBe("$105 has been charged to your card •••• 4242.");
    expect(claimOpenedExplainer("authorization")).toBe("Your deposit hold was charged while the claim is reviewed.");
    expect(claimReviewWhy("authorization").title).toBe("Why was I charged?");
    expect(claimOpenedOwnerLine(105, "authorization")).toBe("Claim opened. Deposit charged while it’s reviewed.");
    // Charge mode: already charged, so it is held while the claim is reviewed.
    expect(claimOpenedHeadline("refundable_charge")).toBe("Deposit held");
    expect(claimOpenedChargedLine(105, "4242", "refundable_charge")).toBe("$105 is held while the claim is reviewed.");
    expect(claimOpenedExplainer("refundable_charge")).toBe("Your deposit was already charged. It stays held while the claim is reviewed.");
    expect(claimReviewWhy("refundable_charge").title).toBe("Why is my deposit held?");
    expect(claimOpenedOwnerLine(105, "refundable_charge")).toBe("Claim opened. Deposit held while it’s reviewed.");
    for (const mode of ["authorization", "refundable_charge"]) {
      expect(JSON.stringify([claimOpenedExplainer(mode), claimReviewWhy(mode)])).not.toMatch(/temporary hold/i);
    }
  });

  it("claim strings", () => {
    expect(claimOpenedChargedLine(105, "4242")).toBe("$105 has been charged to your card •••• 4242.");
    expect(claimOpenedOwnerLine(105)).toBe("Claim opened. Deposit charged while it’s reviewed.");
    expect(claimOpenedOwnerLine(105, "refundable_charge")).toBe("Claim opened. Deposit held while it’s reviewed.");
    expect(claimRefundedLine(105, "4242")).toBe("$105 refunded to your card •••• 4242.");
    expect(claimResolvedOwnerLine({ refundedAmount: 75, retainedAmount: 30 })).toBe(
      "Claim resolved · $75 refunded · $30 awarded to owner",
    );
    expect(claimResolvedOwnerLine({ refundedAmount: 100, retainedAmount: 0 })).toBe("Claim resolved · $100 refunded");
    expect(claimResolvedOwnerLine({ refundedAmount: 0, retainedAmount: 100 })).toBe("Claim resolved · $100 awarded to owner");
  });

  it("outcomes", () => {
    expect(claimOutcome({ refundedAmount: 105, retainedAmount: 0 })).toBe("refunded_full");
    expect(claimOutcome({ refundedAmount: 75, retainedAmount: 30 })).toBe("refunded_partial");
    expect(claimOutcome({ refundedAmount: 0, retainedAmount: 105 })).toBe("retained_full");
    expect(claimResolvedSummary({ chargedAmount: 105, refundedAmount: 0, retainedAmount: 30 })).toContain("retained");
    expect(claimResolvedSummary({ chargedAmount: 105, refundedAmount: 0, retainedAmount: 30 })).not.toMatch(/fee/i);
  });

  it("stamp label and notification kinds", () => {
    expect(depositConfirmedStampLabel()).toBe("🔒 Deposit hold authorized. It’s only charged if a claim is opened.");
    expect(depositConfirmedStampLabel({ mode: "refundable_charge" })).toBe("🔒 Deposit charged. Refunded after the item is returned.");
    expect(depositNotificationKind("security_deposit_charged")).toBe("charged");
    expect(depositNotificationKind("security_claim_opened_owner")).toBe("charged");
    expect(depositNotificationKind("security_deposit_refunded")).toBe("refunded");
    expect(depositNotificationKind("security_deposit_retained")).toBe("retained");
    expect(depositNotificationKind("deposit_hold_released")).toBe("released");
    expect(depositNotificationKind("other")).toBeNull();
  });
});

describe("depositReleasedStampLabel", () => {
  it("a released deposit hold reads as released", () => {
    expect(depositReleasedStampLabel({ depositMode: "authorization", amount: 42 })).toBe("✅ Deposit hold released. You weren’t charged.");
    expect(depositReleasedStampLabel({ amount: "42.00" })).toBe("✅ Deposit hold released. You weren’t charged.");
  });

  it("a released refundable deposit says so", () => {
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", amount: 42 })).toBe("✅ Deposit refunded. It may take 5–10 business days to show on your card.");
  });

  it("the owner never sees the card timing, whoever cancelled", () => {
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", amount: 42, isOwnerView: true })).toBe("✅ Deposit refunded.");
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", amount: 42, isOwnerView: false })).toBe("✅ Deposit refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStampLabel({ depositMode: "authorization", isOwnerView: true })).toBe("✅ Deposit hold released. You weren’t charged.");
  });

  it("the borrower is told when the processing fee came back with the deposit, the owner is not", () => {
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", processingFeeRefunded: true })).toBe("✅ Deposit and processing fee refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", processingFeeRefunded: false })).toBe("✅ Deposit refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", processingFeeRefunded: true, isOwnerView: true })).toBe("✅ Deposit refunded.");
    // An owner-cancelled rental refunds the rental too: the borrower is told the rental fee came back, the owner still just sees "Deposit refunded."
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", processingFeeRefunded: true, rentalFeeRefunded: true })).toBe("✅ Rental fee, deposit and processing fee refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", processingFeeRefunded: true, rentalFeeRefunded: true, isOwnerView: true })).toBe("✅ Rental fee and deposit refunded.");
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", processingFeeRefunded: false, rentalFeeRefunded: true })).toBe("✅ Rental fee and deposit refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStampLabel({ depositMode: "authorization", processingFeeRefunded: true })).toBe("✅ Deposit hold released. You weren’t charged.");
  });

  it("the amount is not shown", () => {
    expect(depositReleasedStampLabel({ depositMode: "authorization" })).toBe("✅ Deposit hold released. You weren’t charged.");
    expect(depositReleasedStampLabel({ depositMode: "refundable_charge", amount: null })).toBe("✅ Deposit refunded. It may take 5–10 business days to show on your card.");
  });
});

describe("returnStampForViewer: the card timing is for the borrower, not the owner", () => {
  const full = "✅ Item returned in good condition. Deposit refunded. It may take 5–10 business days to show on your card.";
  it("drops the timing for the owner who sent it and keeps it for the borrower", () => {
    expect(returnStampForViewer(full, 7, 7)).toBe("✅ Item returned in good condition. Deposit refunded.");
    expect(returnStampForViewer(full, 7, 9)).toBe(full);
  });
  it("leaves every other message alone", () => {
    const hold = "✅ Item returned in good condition. Deposit hold released.";
    expect(returnStampForViewer(hold, 7, 7)).toBe(hold);
    expect(returnStampForViewer(full, null, undefined)).toBe(full);
  });
  it("the sent-as-text stamp with the fee reads 'Deposit refunded.' to the owner", () => {
    const withFee = "✅ Deposit and processing fee refunded. It may take 5–10 business days to show on your card.";
    expect(returnStampForViewer(withFee, 7, 7)).toBe("✅ Deposit refunded.");
    expect(returnStampForViewer(withFee, 7, 9)).toBe(withFee);
  });
  it("the sent-as-text rental stamp reads 'Deposit refunded.' to the owner and is unchanged for the borrower", () => {
    const rental = "✅ Rental fee, deposit and processing fee refunded. It may take 5–10 business days to show on your card.";
    expect(returnStampForViewer(rental, 7, 7)).toBe("✅ Rental fee and deposit refunded.");
    const renterCancelled = "✅ Rental fee and deposit refunded. It may take 5–10 business days to show on your card.";
    expect(returnStampForViewer(renterCancelled, 7, 7)).toBe("✅ Rental fee and deposit refunded.");
    expect(returnStampForViewer(renterCancelled, 7, 9)).toBe(renterCancelled);
    expect(returnStampForViewer(rental, 7, 9)).toBe(rental);
  });
  it("a refund stamp from a cancel or an expiry reads 'Deposit refunded.' to the owner and keeps the timing for the borrower", () => {
    const refund = "✅ Deposit refunded. It may take 5–10 business days to show on your card.";
    expect(returnStampForViewer(refund, 7, 7)).toBe("✅ Deposit refunded.");
    expect(returnStampForViewer(refund, 7, 9)).toBe(refund);
  });
});

describe("returned-pending-review banner", () => {
  const stage = "RETURNED_PENDING_REVIEW";
  it("is hidden after a clean return: deposit released or none, no open claim", () => {
    expect(returnReviewSettled({ stage, claimStatuses: [], deposit: { status: "released" } })).toBe(true);
    expect(returnReviewSettled({ stage, claimStatuses: [], deposit: { phase: "released" } })).toBe(true);
    expect(returnReviewSettled({ stage, claimStatuses: [], deposit: null })).toBe(true);
    expect(returnReviewSettled({ stage, claimStatuses: [], deposit: { phase: "none" } })).toBe(true);
  });
  it("stays hidden once the only claims are finished", () => {
    expect(returnReviewSettled({ stage, claimStatuses: ["REJECTED", "SETTLED"], deposit: { phase: "released" } })).toBe(true);
  });
  it("is shown while a claim is open", () => {
    for (const status of ["OPEN", "CUSTOMER_RESPONSE_PENDING", "UNDER_REVIEW", "APPROVED", "PROCESSING"]) {
      expect(returnReviewSettled({ stage, claimStatuses: [status], deposit: { phase: "released" } })).toBe(false);
    }
  });
  it("is shown while the deposit is still held or charged", () => {
    expect(returnReviewSettled({ stage, claimStatuses: [], deposit: { status: "authorized" } })).toBe(false);
    expect(returnReviewSettled({ stage, claimStatuses: [], deposit: { phase: "hold" } })).toBe(false);
    expect(returnReviewSettled({ stage, claimStatuses: [], deposit: { phase: "charged" } })).toBe(false);
  });
  it("only applies to the returned stage", () => {
    expect(returnReviewSettled({ stage: "OVERDUE", claimStatuses: [], deposit: { phase: "released" } })).toBe(false);
  });
  it("drops the return deadline once the item is back, and keeps it before", () => {
    expect(showReturnDeadline(stage)).toBe(false);
    expect(showReturnDeadline("RETURN_DUE")).toBe(true);
    expect(showReturnDeadline("OVERDUE")).toBe(true);
  });
});

describe("depositTerm", () => {
  it("is the one word claim stamps and cards use for a deposit, borrow or rental alike", () => {
    expect(depositTerm()).toBe("Deposit");
    expect(depositTerm(false)).toBe("deposit");
    expect(["refunded_full", "refunded_partial", "retained_full"].map((o) => claimResolvedTitle(o as never))).toEqual(["Deposit refunded", "Deposit partly refunded", "Deposit retained"]);
    expect(claimReviewWhy().body).toBe("A claim was opened for this transaction, so your deposit hold was charged.");
    expect(CLAIM_RESOLVED_PREVIOUSLY_CHARGED).toBe("The deposit was previously charged because a claim was opened.");
    expect(JSON.stringify([claimOpenedHeadline(), claimResolvedSummary({ chargedAmount: 105, refundedAmount: 0, retainedAmount: 105 })])).not.toMatch(/security deposit/i);
  });
});

describe("in-person deposit reminders", () => {
  it("name the agreed deposit amount, and fall back to plain deposit without one", () => {
    expect(inPersonDepositReminder("owner", "42.00")).toBe("💵 Get the $42 deposit first, then share the Pickup PIN.");
    expect(inPersonDepositReminder("borrower", 42)).toBe("💵 Give the owner the $42 deposit, then ask for the Pickup PIN.");
    expect(inPersonDepositReminder("owner", null)).toBe("💵 Get the deposit first, then share the Pickup PIN.");
  });
});
