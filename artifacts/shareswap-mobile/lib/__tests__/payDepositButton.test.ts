import { CARD_VERIFICATION_MESSAGE, OWNER_CODE_WAITING_FOR_HOLD, depositOpensDayLabel, payDepositButton } from "../depositCopy";
import { paymentErrorMessage } from "../payment-error";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holdsFlag.ts). The flag-off behaviour is in holdsOff tests (lib/__tests__/holdsOff.test.ts and components/__tests__/holdsOff*.test.tsx).
jest.mock("../holdsFlag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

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
  });
  it("reads the opening day in Vancouver time", () => {
    expect(depositOpensDayLabel("2026-12-07T07:00:00.000Z")).toBe("Dec 7");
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
