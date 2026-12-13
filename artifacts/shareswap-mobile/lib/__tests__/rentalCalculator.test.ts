import { calculateRentalPrice, capDepositAtValue, defaultRentalDeposit, defaultWeeklyRate, getDiscountLabel, getDiscountPct, processingFee, processingFeeIfDepositCharged } from "../rental-calculator";
import { BANDS } from "../testing/pricingBandsFixture";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holdsFlag.ts). The flag-off behaviour is in holdsOff tests (lib/__tests__/holdsOff.test.ts and components/__tests__/holdsOff*.test.tsx).
jest.mock("../holdsFlag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

// The rental figures use the server's published numbers (api-server deposit-bands.ts); the app keeps no tables of its own.
describe("rental rate and deposit prefills", () => {
  it("weekly rate is the category's share of the value with a $3 floor", () => {
    expect(defaultWeeklyRate(BANDS, 650, "Electronics")).toBe(46); // 650 x 7% = 45.5
    expect(defaultWeeklyRate(BANDS, 100, "Baby & Kids")).toBe(5);
    expect(defaultWeeklyRate(BANDS, 20, "Hobbies & Collectibles")).toBe(3);
    expect(defaultWeeklyRate(BANDS, 100, "Something else")).toBe(5); // the default rate
  });
  it("deposit is the value's deposit band share (25/30/35/40%) with a $10 floor", () => {
    expect(defaultRentalDeposit(BANDS, 40)).toBe(10);
    expect(defaultRentalDeposit(BANDS, 100)).toBe(30);
    expect(defaultRentalDeposit(BANDS, 350)).toBe(122); // 350 x 35% = 122.49999999999999, as the server rounds it
    expect(defaultRentalDeposit(BANDS, 650)).toBe(260);
  });
  it("$500+ is the top band whatever the category, and the $300+ legacy range has no table to disagree with", () => {
    expect(defaultRentalDeposit(BANDS, 500)).toBe(200);
    expect(defaultRentalDeposit(BANDS, 1250)).toBe(500);
  });
  it("a deposit is never more than the item is worth", () => {
    expect(defaultRentalDeposit(BANDS, 6)).toBe(6); // the $10 floor loses to the value
    expect(capDepositAtValue(400, 300)).toBe(300);
    expect(capDepositAtValue(100, 300)).toBe(100);
  });
  it("returns nothing until the numbers load or when the item has no value", () => {
    expect(defaultWeeklyRate(null, 100, "Electronics")).toBeNull();
    expect(defaultRentalDeposit(null, 100)).toBeNull();
    expect(defaultWeeklyRate(BANDS, 0, "Electronics")).toBeNull();
    expect(defaultRentalDeposit(BANDS, 0)).toBeNull();
    expect(calculateRentalPrice(null, 35, 7)).toBeNull();
  });
});

describe("rental price", () => {
  it("daily is weekly / 7 and a week costs the weekly rate", () => {
    expect(calculateRentalPrice(BANDS, 35, 7)).toMatchObject({ dailyRate: 5, subtotal: 35, discountPct: 0, total: 35 });
  });
  it("10% off from 14 days and 20% off from 28 days", () => {
    expect(getDiscountPct(BANDS, 13)).toBe(0);
    expect(getDiscountPct(BANDS, 14)).toBe(10);
    expect(getDiscountPct(BANDS, 27)).toBe(10);
    expect(getDiscountPct(BANDS, 28)).toBe(20);
    expect(getDiscountLabel(BANDS, 30)).toBe("20% off — monthly rate");
    expect(calculateRentalPrice(BANDS, 35, 14)).toMatchObject({ subtotal: 70, discountAmount: 7, total: 63 });
  });
  it("the processing fee is the server's rate on rental plus deposit", () => {
    // The one processing fee, on what is actually charged: a held deposit is not charged, so the fee is on the rental alone; a charged deposit adds to the base.
    expect(processingFee(BANDS, 63)).toBe(2.75);
    expect(processingFeeIfDepositCharged(BANDS, 63, 100)).toBe(6.5); // on 63 + 100: Stripe cost + 25%, rounded up to 5 cents
    expect(processingFee(BANDS, 63)).toBeLessThan(processingFeeIfDepositCharged(BANDS, 63, 100) as number);
    expect(processingFee(null, 63)).toBeNull();
    expect(processingFeeIfDepositCharged(null, 63, 100)).toBeNull();
  });
});
