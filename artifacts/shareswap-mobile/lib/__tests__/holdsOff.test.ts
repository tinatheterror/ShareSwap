import { HOLDS_ENABLED } from "../holdsFlag";
import { borrowDepositFee, borrowDepositMode } from "../pricing-bands-core";
import { depositPhaseDescription, depositPhaseLabel } from "../depositCopy";
import { BANDS } from "../testing/pricingBandsFixture";

// HOLDS_ENABLED is false for launch (lib/holdsFlag.ts): every in-app trust deposit is a refundable charge plus the processing fee. Nothing mocks
// the switch in this file; the tests of the hold wording mock it on.

describe("with holds off, every in-app deposit is a refundable charge with the fee", () => {
  it("the switch ships off, and no borrow length is a hold", () => {
    expect(HOLDS_ENABLED).toBe(false);
    expect(BANDS.borrowDeposit.maxHeldDays).toBe(3); // the server's numbers still say 3 in this fixture; the switch wins
    for (const days of [1, 2, 3, 4, 10]) expect(borrowDepositMode(BANDS, days)).toBe("refundable_charge");
    expect(borrowDepositMode(null, 2)).toBeNull();
  });

  it("a 1 to 3 day borrow carries the same fee as a long one ($120 deposit: $4.90)", () => {
    for (const days of [1, 2, 3, 5]) expect(borrowDepositFee(BANDS, 120, days)).toBe(4.9);
  });

  it("a released deposit reads as refunded, not as a hold released", () => {
    expect(depositPhaseLabel("released")).toBe("Deposit refunded");
    expect(depositPhaseDescription("released", { amount: 105 })).toBe("$105 deposit refunded to your card.");
  });
});

import { cardLabel } from "../chargeCard";
import { depositFailureNote } from "../depositCopy";

test("the second line under a card error says nothing about a hold while holds are off", () => {
  expect(depositFailureNote()).toBe("You weren't charged.");
});

test("the card row label", () => {
  expect(cardLabel("visa", "0341")).toBe("Visa •••• 0341");
  expect(cardLabel("amex", "0005")).toBe("American Express •••• 0005");
  expect(cardLabel("visa", null)).toBeNull();
});
