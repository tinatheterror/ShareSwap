import { readFileSync } from "fs";
import { join } from "path";
import { depositBelowMinimum, rentalDepositMinimum, rentalDepositMinimumMessage } from "../rentalDepositMinimum";
import { BANDS } from "../testing/pricingBandsFixture";

describe("rental deposit minimum (mobile)", () => {
  it("is the server's borrow minimum, $5, and says 'Minimum deposit is $5'", () => {
    expect(rentalDepositMinimum(BANDS)).toBe(5);
    expect(rentalDepositMinimum(null)).toBe(5);
    expect(rentalDepositMinimumMessage(5)).toBe("Minimum deposit is $5");
  });
  it("a typed deposit under it, including 0, is flagged; $5 or more is not", () => {
    for (const typed of [0, 1, 4]) expect(depositBelowMinimum(typed, 5)).toBe(true);
    for (const typed of [5, 6, 40]) expect(depositBelowMinimum(typed, 5)).toBe(false);
    expect(depositBelowMinimum(null, 5)).toBe(false);
  });
});

describe("help page wording on deposits (mobile)", () => {
  const help = readFileSync(join(__dirname, "../../app/help.tsx"), "utf8");
  it("says the minimum deposit is $5 for borrows and rentals", () => {
    expect(help).toContain("Minimum deposit is $5 for both borrows and rentals");
    expect(help).toContain("The minimum deposit is $5, the same as for borrows, even if the item is worth less.");
  });
  it("replaces the cash-based line", () => {
    expect(help).not.toContain("cash-based");
    expect(help).toContain("Rental deposits are charged to the renter's card and refunded after the item is returned, unless the owner reports a problem.");
  });
});
