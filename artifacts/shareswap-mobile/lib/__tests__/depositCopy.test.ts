import {
  formatMoney, holdReleasedMessage, resolveDepositPhase, returnReviewSettled, showReturnDeadline, depositSummaryLine, depositMethodSummaryLine, depositTerm, HOLD_CONFIRM_LINE, holdTitle, holdPendingNote, holdReleaseExplainer,
  claimOpenedBorrowerCopy, claimOpenedOwnerLine, claimResolvedBorrowerCopy, claimResolvedCardView, claimResolvedOwnerLine,
  depositConfirmedStamp, depositNotificationKind, depositReleasedStamp, returnStampForViewer, CANCEL_BOOKING_MESSAGE, CLAIM_REVIEW_TOP,
} from "../depositCopy";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holdsFlag.ts). The flag-off behaviour is in holdsOff tests (lib/__tests__/holdsOff.test.ts and components/__tests__/holdsOff*.test.tsx).
jest.mock("../holdsFlag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

const BANNED = /deposit secured|funds secured|payment completed|deposit processed|authorization expires/i;

describe("depositCopy", () => {
  it("formats money", () => {
    expect(formatMoney(105)).toBe("$105");
    expect(formatMoney("30.5")).toBe("$30.50");
    expect(formatMoney(null)).toBe("$0");
  });

  it("derives phase from backend phase or falls back to status", () => {
    expect(resolveDepositPhase({ phase: "charged", status: "captured" })).toBe("charged");
    expect(resolveDepositPhase({ status: "authorized" })).toBe("hold");
    expect(resolveDepositPhase({ status: "held" })).toBe("hold");
    expect(resolveDepositPhase({ status: "captured" })).toBe("charged");
    expect(resolveDepositPhase({ status: "released" })).toBe("released");
    expect(resolveDepositPhase({ status: "settled" })).toBe("resolved");
    expect(resolveDepositPhase(null)).toBe("none");
    expect(resolveDepositPhase({ mode: "refundable_charge", status: "secured", phase: "hold" })).toBe("charged");
  });

  it("the request card's deposit line is the amount only, whatever happened to the deposit", () => {
    for (const phase of ["none", "hold", "charged", "released", "resolved"] as const) {
      expect(depositSummaryLine({ phase, amount: 105, chargedAmount: 105, refundedAmount: 5, retainedAmount: 100 })).toBe("Deposit: $105");
    }
    expect(depositSummaryLine({ mode: "refundable_charge", status: "released", amount: 42 })).toBe("Deposit: $42");
    expect(depositSummaryLine(null, 42)).toBe("Deposit: $42");
    expect(depositSummaryLine(null)).toBeNull();
  });

  it("builds hold explainers", () => {
    expect(holdTitle(105)).toBe("$105 deposit hold");
    expect(holdPendingNote(105)).toContain("This is a deposit hold, not a charge. Your card may show $105 as pending or temporarily unavailable.");
    expect(holdReleaseExplainer(105)).toBe("After the item is returned normally, the $105 hold is released. If a claim is opened, the deposit may be charged while the claim is reviewed.");
    expect(CANCEL_BOOKING_MESSAGE).toBe("Your deposit hold will be released. You will not be charged.");
    expect(holdReleasedMessage(105)).toBe("$105 deposit hold released. You were not charged.");
  });

  it("a released deposit is a one-line chat stamp that is mode-based", () => {
    expect(depositReleasedStamp({ depositMode: "authorization", amount: 42 })).toBe("✅ Deposit hold released. You weren’t charged.");
    expect(depositReleasedStamp({ amount: "42.00" })).toBe("✅ Deposit hold released. You weren’t charged.");
    expect(depositReleasedStamp({ depositMode: "refundable_charge", amount: 42 })).toBe("✅ Deposit refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStamp(undefined)).toBe("✅ Deposit hold released. You weren’t charged.");
    expect(depositReleasedStamp({ depositMode: "refundable_charge" })).toBe("✅ Deposit refunded. It may take 5–10 business days to show on your card.");
  });

  it("the owner never sees the card timing on the released stamp, whoever cancelled", () => {
    expect(depositReleasedStamp({ depositMode: "refundable_charge", amount: 42 }, true)).toBe("✅ Deposit refunded.");
    expect(depositReleasedStamp({ depositMode: "refundable_charge", amount: 42 }, false)).toBe("✅ Deposit refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStamp({ depositMode: "authorization" }, true)).toBe("✅ Deposit hold released. You weren’t charged.");
  });

  it("the borrower is told when the processing fee came back with the deposit, the owner is not", () => {
    expect(depositReleasedStamp({ depositMode: "refundable_charge", processingFeeRefunded: true })).toBe("✅ Deposit and processing fee refunded. It may take 5–10 business days to show on your card.");
    // An owner-cancelled rental refunds the rental too: the borrower is told, the owner still just sees "Deposit refunded."
    expect(depositReleasedStamp({ depositMode: "refundable_charge", processingFeeRefunded: true, rentalFeeRefunded: true })).toBe("✅ Rental fee, deposit and processing fee refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStamp({ depositMode: "refundable_charge", processingFeeRefunded: true, rentalFeeRefunded: true }, true)).toBe("✅ Rental fee and deposit refunded.");
    expect(depositReleasedStamp({ depositMode: "refundable_charge", processingFeeRefunded: false, rentalFeeRefunded: true })).toBe("✅ Rental fee and deposit refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStamp({ depositMode: "refundable_charge", processingFeeRefunded: false })).toBe("✅ Deposit refunded. It may take 5–10 business days to show on your card.");
    expect(depositReleasedStamp({ depositMode: "refundable_charge", processingFeeRefunded: true }, true)).toBe("✅ Deposit refunded.");
    expect(depositReleasedStamp({ depositMode: "authorization", processingFeeRefunded: true })).toBe("✅ Deposit hold released. You weren’t charged.");
  });

  it("claim opened copy depends on the deposit mode", () => {
    const hold = claimOpenedBorrowerCopy({ amount: 105, cardLast4: "4242", mode: "authorization" });
    expect(hold.title).toBe("Deposit charged");
    expect(hold.body).toBe("$105 has been charged to your card •••• 4242.");
    expect(hold.detail).toBe("Your deposit hold was charged while the claim is reviewed.");
    expect(claimOpenedOwnerLine(105, "authorization")).toBe("Claim opened. Deposit charged while it’s reviewed.");
    const charge = claimOpenedBorrowerCopy({ amount: 105, cardLast4: "4242", mode: "refundable_charge" });
    expect(charge.title).toBe("Deposit held");
    expect(charge.body).toBe("$105 is held while the claim is reviewed.");
    expect(charge.detail).toBe("Your deposit was already charged. It stays held while the claim is reviewed.");
    expect(claimOpenedOwnerLine(105, "refundable_charge")).toBe("Claim opened. Deposit held while it’s reviewed.");
    expect(JSON.stringify([hold, charge])).not.toMatch(/temporary hold/i);
  });

  it("claim opened copy is explicit", () => {
    const c = claimOpenedBorrowerCopy({ amount: 105, cardLast4: "4242" });
    expect(c.title).toBe("Deposit charged");
    expect(c.body).toBe("$105 has been charged to your card •••• 4242.");
    expect(c.detail).toBe("Your deposit hold was charged while the claim is reviewed.");
    expect(JSON.stringify(c)).not.toMatch(/temporary hold/i);
    expect(JSON.stringify(c)).not.toMatch(/deposit held|on hold|secured/i);
    expect(claimOpenedOwnerLine(105)).toBe("Claim opened. Deposit charged while it’s reviewed.");
    expect(claimOpenedOwnerLine(105, "refundable_charge")).toBe("Claim opened. Deposit held while it’s reviewed.");
    expect(CLAIM_REVIEW_TOP.whyTitle).toBe("Why was I charged?");
  });

  it("claim resolved copy covers refund, partial and retained", () => {
    const full = claimResolvedBorrowerCopy({ chargedAmount: 105, refundedAmount: 105, retainedAmount: 0, cardLast4: "4242", outcome: "refunded_full" });
    expect(full.title).toBe("Deposit refunded");
    expect(full.body).toBe("$105 refunded to your card •••• 4242.");
    const partial = claimResolvedBorrowerCopy({ chargedAmount: 105, refundedAmount: 75, retainedAmount: 30 });
    expect(partial.body).toBe("$75 refunded to your card.");
    expect(partial.detail).toContain("$30 retained based on the claim outcome.");
    expect(partial.rows).toEqual([
      { label: "Charged", value: "$105" }, { label: "Refunded", value: "$75" }, { label: "Retained", value: "$30" },
    ]);
    const kept = claimResolvedBorrowerCopy({ chargedAmount: 105, refundedAmount: 0, retainedAmount: 30, outcome: "retained_full" });
    expect(kept.title).toBe("Deposit retained");
    expect(kept.body).toBe("$30 of your $105 deposit was retained based on the claim outcome.");
    expect(JSON.stringify([full, partial, kept])).not.toMatch(/\bfee\b/i);
    expect(claimResolvedOwnerLine(75, 30)).toBe("Claim resolved · $75 refunded · $30 awarded to owner");
    expect(claimResolvedOwnerLine(100, 0)).toBe("Claim resolved · $100 refunded");
    expect(claimResolvedOwnerLine(0, 100)).toBe("Claim resolved · $100 awarded to owner");
  });

  it("relabels the deposit_confirmed stamp", () => {
    expect(depositConfirmedStamp({})).toBe("🔒 Deposit hold authorized. It’s only charged if a claim is opened.");
    expect(depositConfirmedStamp({ mode: "refundable_charge" })).toBe("🔒 Deposit charged. Refunded after the item is returned.");
    expect(depositConfirmedStamp(undefined)).not.toMatch(BANNED);
  });

  it("maps deposit notification types", () => {
    expect(depositNotificationKind("security_deposit_charged")).toBe("charged");
    expect(depositNotificationKind("security_claim_opened_owner")).toBe("charged");
    expect(depositNotificationKind("security_deposit_refunded")).toBe("refunded");
    expect(depositNotificationKind("security_deposit_retained")).toBe("retained");
    expect(depositNotificationKind("deposit_hold_released")).toBe("released");
    expect(depositNotificationKind("badge_earned")).toBeNull();
  });
});

describe("claimResolvedCardView", () => {
  const cases: [string, string][] = [
    ["refunded_full", "Claim resolved · $100 refunded"],
    ["awarded_full", "Claim resolved · $100 awarded to owner"],
    ["refunded_partial", "Claim resolved · $40 refunded · $60 awarded to owner"],
    ["hold_released", "Claim resolved · Deposit hold released"],
  ];
  it.each(cases)("renders the server text for %s to both the borrower and the owner", (outcome, content) => {
    for (const isOwnerView of [true, false]) {
      const view = claimResolvedCardView({ content, outcome, isOwnerView });
      expect(view.body).toBe(content);
      expect(`${view.body} ${view.detail}`).not.toMatch(/retained|\bkept\b/i);
    }
  });
  it("only says the deposit was previously charged when money was actually charged", () => {
    expect(claimResolvedCardView({ content: "x", outcome: "hold_released", isOwnerView: false }).detail).toBe("");
    expect(claimResolvedCardView({ content: "x", outcome: "refunded_full", isOwnerView: false }).detail).toMatch(/previously charged/);
    expect(claimResolvedCardView({ content: "x", outcome: "refunded_full", isOwnerView: true }).detail).toBe("");
  });
  it("tones the card by who got the money", () => {
    expect(claimResolvedCardView({ content: "x", outcome: "awarded_full", isOwnerView: false }).tone).toBe("awarded");
    expect(claimResolvedCardView({ content: "x", outcome: "retained_full", isOwnerView: false }).tone).toBe("awarded");
    expect(claimResolvedCardView({ content: "x", outcome: "refunded_partial", isOwnerView: false }).tone).toBe("refunded");
    expect(claimResolvedCardView({ content: "x", outcome: "awarded_full", isOwnerView: true }).tone).toBe("owner");
  });
});

describe("returnStampForViewer: the card timing is for the borrower, not the owner", () => {
  const full = "✅ Item returned in good condition. Deposit refunded. It may take 5–10 business days to show on your card.";
  test("drops the timing for the owner who sent it and keeps it for the borrower", () => {
    expect(returnStampForViewer(full, 7, 7)).toBe("✅ Item returned in good condition. Deposit refunded.");
    expect(returnStampForViewer(full, 7, 9)).toBe(full);
  });
  test("leaves every other message alone", () => {
    const hold = "✅ Item returned in good condition. Deposit hold released.";
    expect(returnStampForViewer(hold, 7, 7)).toBe(hold);
    expect(returnStampForViewer(full, null, undefined)).toBe(full);
  });
  test("the sent-as-text stamp with the fee reads 'Deposit refunded.' to the owner", () => {
    const withFee = "✅ Deposit and processing fee refunded. It may take 5–10 business days to show on your card.";
    expect(returnStampForViewer(withFee, 7, 7)).toBe("✅ Deposit refunded.");
    expect(returnStampForViewer(withFee, 7, 9)).toBe(withFee);
  });
  test("the sent-as-text rental stamp reads 'Deposit refunded.' to the owner and is unchanged for the borrower", () => {
    const rental = "✅ Rental fee, deposit and processing fee refunded. It may take 5–10 business days to show on your card.";
    expect(returnStampForViewer(rental, 7, 7)).toBe("✅ Rental fee and deposit refunded.");
    const renterCancelled = "✅ Rental fee and deposit refunded. It may take 5–10 business days to show on your card.";
    expect(returnStampForViewer(renterCancelled, 7, 7)).toBe("✅ Rental fee and deposit refunded.");
    expect(returnStampForViewer(renterCancelled, 7, 9)).toBe(renterCancelled);
    expect(returnStampForViewer(rental, 7, 9)).toBe(rental);
  });
  test("a refund stamp from a cancel or an expiry reads 'Deposit refunded.' to the owner and keeps the timing for the borrower", () => {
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

describe("depositMethodSummaryLine", () => {
  it("names the method and the amount on a borrow card once it is in progress or beyond", () => {
    expect(depositMethodSummaryLine("in_app", 5)).toBe("In-app Deposit: $5");
    expect(depositMethodSummaryLine("in_person", "5.00")).toBe("In-person Deposit: $5");
    expect(depositMethodSummaryLine("in_person", null)).toBe("In-person Deposit");
  });
});

describe("HOLD_CONFIRM_LINE", () => {
  it("is the one short line on the confirm sheets for a hold", () => {
    expect(HOLD_CONFIRM_LINE).toBe("Not a charge. Released after return unless there's a claim.");
  });
});

describe("depositTerm", () => {
  it("is the one word claim stamps and cards use for a deposit", () => {
    expect(depositTerm()).toBe("Deposit");
    expect(depositTerm(false)).toBe("deposit");
    expect(JSON.stringify([claimOpenedBorrowerCopy({ amount: 105 }), claimResolvedBorrowerCopy({ chargedAmount: 105, refundedAmount: 75, retainedAmount: 30, outcome: "refunded_partial" })])).not.toMatch(/security deposit/i);
  });
});
