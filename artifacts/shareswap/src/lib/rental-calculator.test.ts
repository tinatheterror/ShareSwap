import { describe, expect, it } from "vitest";
import { calculateRentalDeposit, calculateRentalPrice, calculateRentalRate, getDiscountLabel, getDiscountPct } from "./rental-calculator";
import { TEST_BANDS as bands } from "./test-bands";

describe("rental rate and deposit from the server's numbers", () => {
  it("weekly rate is the category's share of the value, with the $3 floor", () => {
    expect(calculateRentalRate(400, "Electronics", bands)!.weeklyRate).toBe(28);
    expect(calculateRentalRate(400, "Tools & Equipment", bands)!.weeklyRate).toBe(24);
    expect(calculateRentalRate(400, "Something else", bands)!.weeklyRate).toBe(20);
    expect(calculateRentalRate(10, "Baby & Kids", bands)!.weeklyRate).toBe(3);
  });

  it("deposit is the value's band share, with the $10 floor, and never more than the item is worth", () => {
    expect(calculateRentalDeposit(40, bands)!.deposit).toBe(10);
    expect(calculateRentalDeposit(125, bands)!.deposit).toBe(38);
    expect(calculateRentalDeposit(350, bands)!.deposit).toBe(122);
    expect(calculateRentalDeposit(1250, bands)!.deposit).toBe(500);
    expect(calculateRentalDeposit(6, bands)!.deposit).toBe(6);
  });

  it("condition does not move the band: the same value gives the same deposit", () => {
    // there is no condition input at all: the AI value already prices condition in
    expect(calculateRentalDeposit(300, bands)).toEqual(calculateRentalDeposit(300, bands));
    expect(calculateRentalDeposit(300, bands)!.depositPercentage).toBe(35);
  });

  it("long rentals get the server's discounts: 10% from 14 days, 20% from 28", () => {
    expect(getDiscountPct(13, bands)).toBe(0);
    expect(getDiscountPct(14, bands)).toBe(10);
    expect(getDiscountPct(28, bands)).toBe(20);
    expect(getDiscountLabel(28, bands)).toBe("20% off — monthly rate");
    expect(calculateRentalPrice(70, 28, bands)).toMatchObject({ subtotal: 280, discountAmount: 56, total: 224 });
  });

  it("returns nothing before the tables load or for an item with no value", () => {
    expect(calculateRentalRate(100, "Baby & Kids", null)).toBeNull();
    expect(calculateRentalDeposit(100, null)).toBeNull();
    expect(calculateRentalDeposit(0, bands)).toBeNull();
    expect(calculateRentalPrice(70, 7, null)).toBeNull();
  });
});
