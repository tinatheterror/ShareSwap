import { describe, expect, it } from "vitest";
import { depositBandFor, shareCoinTierFor, shareCoinsForTierFromBands } from "./pricing-bands";
import { TEST_BANDS as bands } from "./test-bands";

describe("ShareCoin tier from the owner's price range and condition (never from the AI value)", () => {
  it("Under $50 is tier 1, $50-$199 tier 2, $200-$499 tier 3, $500+ tier 4", () => {
    expect(shareCoinTierFor("Under $50", "Good", bands)).toBe(1);
    expect(shareCoinTierFor("$50–$199", "Good", bands)).toBe(2);
    expect(shareCoinTierFor("$200–$499", "Good", bands)).toBe(3);
    expect(shareCoinTierFor("$500+", "Good", bands)).toBe(4);
  });

  it("Fair and Well Loved drop one tier, never below 1; New / Like New and Good do not", () => {
    expect(shareCoinTierFor("$500+", "Fair", bands)).toBe(3);
    expect(shareCoinTierFor("$500+", "Well Loved", bands)).toBe(3);
    expect(shareCoinTierFor("Under $50", "Well Loved", bands)).toBe(1);
    expect(shareCoinTierFor("$200–$499", "New / Like New", bands)).toBe(3);
  });

  it("an old range that is gone has no tier, and nothing is guessed before the tables load", () => {
    expect(shareCoinTierFor("$500–$2,000", "Good", bands)).toBeNull();
    expect(shareCoinTierFor("$500+", "Good", null)).toBeNull();
  });

  it("the ShareCoin value of a tier comes from the server's table", () => {
    expect(shareCoinsForTierFromBands(4, bands)).toBe(40);
    expect(shareCoinsForTierFromBands(null, bands)).toBeNull();
  });
});

describe("deposit band comes from the value, not from condition or ShareCoin tier", () => {
  it("a Fair $600 item drops a ShareCoin tier (to 3) but stays in deposit band 4", () => {
    expect(shareCoinTierFor("$500+", "Fair", bands)).toBe(3);
    expect(depositBandFor(600, bands)!.band).toBe(4);
  });
  it("band edges", () => {
    expect(depositBandFor(49.99, bands)!.band).toBe(1);
    expect(depositBandFor(50, bands)!.band).toBe(2);
    expect(depositBandFor(500, bands)!.band).toBe(4);
  });
});
