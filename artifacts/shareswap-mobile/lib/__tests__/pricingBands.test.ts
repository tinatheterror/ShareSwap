import { shareCoinsForTier, shareCoinTier } from "../pricing-bands-core";
import { BANDS } from "../testing/pricingBandsFixture";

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
