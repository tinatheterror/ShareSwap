import { borrowDepositFee, borrowDepositMode, borrowRuleDays, processingFeeFor, shareCoinsForTier, shareCoinTier } from "../pricing-bands-core";
import { BANDS } from "../testing/pricingBandsFixture";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holdsFlag.ts). The flag-off behaviour is in holdsOff tests (lib/__tests__/holdsOff.test.ts and components/__tests__/holdsOff*.test.tsx).
jest.mock("../holdsFlag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

// The list-an-item form shows the ShareCoin tier from the server's table: the owner's price range and the condition, never the AI value.
describe("ShareCoin tier from the original price range and condition", () => {
  it("Under $50 = 1, $50-$199 = 2, $200-$499 = 3, $500+ = 4", () => {
    expect(shareCoinTier(BANDS, "Under $50", "Good")).toBe(1);
    expect(shareCoinTier(BANDS, "$50–$199", "Good")).toBe(2);
    expect(shareCoinTier(BANDS, "$200–$499", "Good")).toBe(3);
    expect(shareCoinTier(BANDS, "$500+", "New / Like New")).toBe(4);
  });
  it("Fair and Well Loved drop one tier, never below 1", () => {
    expect(shareCoinTier(BANDS, "$500+", "Fair")).toBe(3);
    expect(shareCoinTier(BANDS, "$200–$499", "Well Loved")).toBe(2);
    expect(shareCoinTier(BANDS, "Under $50", "Fair")).toBe(1);
  });
  it("the old $500–$2,000 range is gone", () => {
    expect(shareCoinTier(BANDS, "$500–$2,000", "Good")).toBeNull();
  });
  it("is null until the numbers load", () => {
    expect(shareCoinTier(null, "$500+", "Good")).toBeNull();
    expect(shareCoinsForTier(null, 4)).toBeNull();
  });
  it("what a tier is worth in ShareCoins comes from the server", () => {
    expect(shareCoinsForTier(BANDS, 4)).toBe(40);
    expect(shareCoinsForTier(BANDS, 1)).toBe(5);
  });
});

// The borrow deposit: held for 1-4 days (no fee), charged for 5 days or more with Stripe's cost + 25% as a processing fee (one payment).
describe("borrow deposit rule and processing fee, as the server charges them", () => {
  it("1 to 3 days is a hold, 4 or more a refundable charge, and null until the numbers load", () => {
    expect([1, 2, 3].map((d) => borrowDepositMode(BANDS, d))).toEqual(["authorization", "authorization", "authorization"]);
    expect([4, 5, 6, 14].map((d) => borrowDepositMode(BANDS, d))).toEqual(["refundable_charge", "refundable_charge", "refundable_charge", "refundable_charge"]);
    expect(borrowDepositMode(null, 3)).toBeNull();
  });
  it("counts the days the way the server does: return minus start, from now when there is no start", () => {
    const start = new Date("2026-10-05T12:00:00.000Z");
    const day = (n: number) => new Date(start.getTime() + n * 86_400_000);
    expect(borrowRuleDays(start, day(3))).toBe(3);
    expect(borrowRuleDays(start, day(4))).toBe(4);
    expect(borrowRuleDays(start, null)).toBe(1);
    expect(borrowRuleDays(null, new Date(start.getTime() + 36 * 3_600_000), start)).toBe(2);
  });
  it("a hold has no fee; a charge has the server's fee (the same table the API tests pin)", () => {
    for (const deposit of [5, 20, 63, 400]) expect(borrowDepositFee(BANDS, deposit, 3)).toBe(0);
    const table: [number, number][] = [[5, 0.6], [20, 1.15], [40, 1.9], [63, 2.75], [105, 4.35], [150, 6], [250, 9.75], [400, 15.35]];
    for (const [deposit, fee] of table) expect(borrowDepositFee(BANDS, deposit, 5)).toBe(fee);
    expect(borrowDepositFee(null, 63, 5)).toBeNull();
    expect(borrowDepositFee(BANDS, 0, 5)).toBe(0);
  });
});

// The one processing fee, mirrored from the server (deposit-bands.ts processingFeeFor): the same table the server's test asserts.
describe("the one processing fee, for borrows and rentals", () => {
  it("matches the server: Stripe cost + 25%, rounded up to 5 cents, on the total charged", () => {
    const table: [number, number][] = [[5, 0.6], [20, 1.15], [40, 1.9], [63, 2.75], [70, 3], [105, 4.35], [163, 6.5], [250, 9.75], [400, 15.35]];
    for (const [total, fee] of table) expect(processingFeeFor(BANDS, total)).toBe(fee);
    expect(processingFeeFor(BANDS, 0)).toBe(0);
    expect(processingFeeFor(null, 70)).toBeNull();
  });
  it("a borrow's deposit fee is the same function, and a hold has none", () => {
    expect(borrowDepositFee(BANDS, 105, 5)).toBe(processingFeeFor(BANDS, 105));
    expect(borrowDepositFee(BANDS, 105, 3)).toBe(0);
  });
});
