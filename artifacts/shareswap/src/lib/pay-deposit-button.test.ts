import { describe, expect, it } from "vitest";
import { CARD_VERIFICATION_MESSAGE, OWNER_CODE_WAITING_FOR_HOLD, depositOpensDayLabel, payDepositButton } from "./deposit-copy";
import { paymentErrorMessage } from "./payment-error";

// A Dec 8 start opens at 12:00 AM Vancouver time on Dec 7: 7:00 UTC (UTC-7 all year since 2026) (the label always reads the day in Vancouver).
const OPENS = "2026-12-07T07:00:00.000Z";

describe("the Pay deposit button for a borrow with a deposit hold", () => {
  it("is greyed out until it opens, and says when", () => {
    expect(payDepositButton({ depositOpensAt: OPENS, depositNotYetOpen: true })).toEqual({ label: "Pay deposit (opens Dec 7)", disabled: true });
  });
  it("reads 'Pay deposit' once it is open", () => {
    expect(payDepositButton({ depositOpensAt: OPENS, depositNotYetOpen: false })).toEqual({ label: "Pay deposit", disabled: false });
  });
  it("is always open for a deposit that is not a hold, keeping its own label", () => {
    expect(payDepositButton({ depositOpensAt: null }, "Pay deposit")).toEqual({ label: "Pay deposit", disabled: false });
    expect(payDepositButton({}, "Pay deposit")).toEqual({ label: "Pay deposit", disabled: false });
    expect(payDepositButton({ depositNotYetOpen: true }, "Pay deposit")).toEqual({ label: "Pay deposit", disabled: false });
  });
  it("reads the opening day in Vancouver time, not the viewer's", () => {
    expect(depositOpensDayLabel("2026-12-07T07:00:00.000Z")).toBe("Dec 7");
    expect(depositOpensDayLabel("2026-12-08T06:59:00.000Z")).toBe("Dec 7");
    expect(depositOpensDayLabel("2026-12-07T06:59:00.000Z")).toBe("Dec 6");
    expect(depositOpensDayLabel("2027-07-07T07:00:00.000Z")).toBe("Jul 7");
  });
});

describe("the other deposit hold wording", () => {
  it("tells the owner when the code will be available", () => {
    expect(OWNER_CODE_WAITING_FOR_HOLD).toBe("Waiting for the borrower to place their deposit hold.");
  });
  it("tells a borrower whose bank wants verification to use a different card", () => {
    expect(CARD_VERIFICATION_MESSAGE).toBe("Your bank needs extra verification for this card. Try a different card.");
    expect(paymentErrorMessage({ code: "CARD_VERIFICATION_REQUIRED" })).toBe(CARD_VERIFICATION_MESSAGE);
  });
});
