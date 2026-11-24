import { describe, expect, it } from "vitest";
import { calculateMultiSwap, calculateSwap, getSwapEligibility, getTierShareCoins, sumTierShareCoins } from "./swap-calculator";
import { setPricingBands, type PricingBands } from "./pricing-bands";
import { TEST_BANDS } from "./test-bands";

describe("swap calculator uses the server's ShareCoin tier table", () => {
  it("reads each tier's value from the numbers the server sent, not from a table of its own", () => {
    const changed: PricingBands = { ...TEST_BANDS, shareCoins: { ...TEST_BANDS.shareCoins, byTier: { "1": 6, "2": 11, "3": 21, "4": 41 } } };
    expect([1, 2, 3, 4].map((tier) => getTierShareCoins(tier, changed))).toEqual([6, 11, 21, 41]);
    expect([1, 2, 3, 4].map((tier) => getTierShareCoins(tier, TEST_BANDS))).toEqual([5, 10, 20, 40]);
    expect(sumTierShareCoins([1, 4, 4], changed)).toBe(88);
  });

  it("has no numbers before the tables load (a dash on screen, never a guess)", () => {
    setPricingBands(null);
    expect(getTierShareCoins(2)).toBeNull();
    expect(sumTierShareCoins([1, 2])).toBeNull();
    expect(calculateSwap(1, 2)).toBeNull();
    expect(getSwapEligibility(2)).toBeNull();
  });

  it("reads the loaded store by default, and an unknown tier has no value", () => {
    setPricingBands(TEST_BANDS);
    expect(getTierShareCoins(3)).toBe(20);
    expect(getTierShareCoins(9)).toBeNull();
    expect(calculateSwap(1, 4)!.fairness).toBe("not_allowed");
    expect(calculateSwap(1, 2)!.offsetRequired).toBe(5);
    expect(getSwapEligibility(3)!.yourShareCoins).toBe(20);
    setPricingBands(null);
  });

  it("still compares two totals the same way", () => {
    expect(calculateMultiSwap(5, 25).exceedsMax).toBe(false);
    expect(calculateMultiSwap(5, 26).exceedsMax).toBe(true);
    expect(calculateMultiSwap(10, 10).isFair).toBe(true);
  });
});
