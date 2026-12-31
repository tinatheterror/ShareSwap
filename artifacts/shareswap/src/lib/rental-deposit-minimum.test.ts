import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { depositBelowMinimum, depositKeptForNewValue, depositLoweredMessage, rentalDepositMinimum, rentalDepositMinimumMessage, rentalDepositToSend } from "./rental-deposit-minimum";
import { TEST_BANDS } from "./test-bands";

describe("rental deposit minimum (web)", () => {
  it("is the server's borrow minimum, $5, and says 'Minimum deposit is $5'", () => {
    expect(rentalDepositMinimum(TEST_BANDS)).toBe(5);
    expect(rentalDepositMinimum(null)).toBe(5);
    expect(rentalDepositMinimumMessage(5)).toBe("Minimum deposit is $5");
  });
  it("a typed deposit under it, including 0, is flagged; $5 or more and a deposit not typed are not", () => {
    for (const typed of [0, 1, 4, 4.99]) expect(depositBelowMinimum(typed, 5)).toBe(true);
    for (const typed of [5, 6, 40]) expect(depositBelowMinimum(typed, 5)).toBe(false);
    expect(depositBelowMinimum(null, 5)).toBe(false);
    expect(depositBelowMinimum(undefined, 5)).toBe(false);
  });
  it("what is sent is never more than the item is worth, but the minimum wins for an item worth less", () => {
    expect(rentalDepositToSend(40, 100, 5)).toBe(40);
    expect(rentalDepositToSend(500, 100, 5)).toBe(100);
    expect(rentalDepositToSend(3, 100, 5)).toBe(5);
    expect(rentalDepositToSend(10, 3, 5)).toBe(5);
  });
});

describe("a new estimate and the owner's own deposit (web)", () => {
  it("keeps what the owner typed, and starts again from the suggestion only when nothing was typed", () => {
    expect(depositKeptForNewValue(60, 280, 5)).toEqual({ deposit: 60, lowered: false });
    expect(depositKeptForNewValue(60, 60, 5)).toEqual({ deposit: 60, lowered: false });
    expect(depositKeptForNewValue(null, 280, 5)).toEqual({ deposit: null, lowered: false });
  });
  it("lowers it only when it is now more than the item is worth, and says so", () => {
    expect(depositKeptForNewValue(120, 100, 5)).toEqual({ deposit: 100, lowered: true });
    expect(depositKeptForNewValue(40, 3, 5)).toEqual({ deposit: 5, lowered: true });
    expect(depositLoweredMessage(100, 100)).toBe("We lowered your deposit to $100: the item is now valued at $100, and a deposit can't be more than that.");
  });
  it("leaves a typed amount under the minimum alone: the form blocks it with its own message", () => {
    expect(depositKeptForNewValue(3, 280, 5)).toEqual({ deposit: 3, lowered: false });
    expect(depositKeptForNewValue(0, 280, 5)).toEqual({ deposit: 0, lowered: false });
  });
});

describe("FAQ wording on deposits (web)", () => {
  const faq = readFileSync(join(process.cwd(), "src/pages/faq-page.tsx"), "utf8").replace(/\s+/g, " ");
  it("says the minimum deposit is $5 for borrows and rentals", () => {
    expect(faq).toContain("Minimum deposit is $5 for both borrows and rentals");
    expect(faq).toContain("The minimum deposit is $5, the same as for borrows, even if the item is worth less.");
  });
  it("replaces the cash-based line", () => {
    expect(faq).not.toContain("cash-based");
    expect(faq).toContain("Rental deposits are charged to the renter's card and refunded after the item is returned, unless the owner reports a problem.");
  });
});
