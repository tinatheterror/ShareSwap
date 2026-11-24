import { borrowTrustDepositQuote, calculateSecurityDeposit, depositBandFor, getTrustScoreDiscount } from "../deposit-calculator";
import { BANDS } from "../testing/pricingBandsFixture";

// Mirrors the server (api-server deposit-bands.ts, trust-deposit-discount.ts and computeAuthoritativeBorrowDeposit) using the numbers
// the server publishes: same bands, same rounding, the discount from the trust level. The app has no table of its own.
describe("trust level discounts", () => {
  it("Newcomer 0, Neighbour 10, Trusted Member 20, Community Pillar 40, ShareSwap Champion 60, at each boundary", () => {
    const cases: [number, number][] = [
      [0, 0], [49, 0], [50, 10], [149, 10], [150, 20], [299, 20], [300, 40], [499, 40], [500, 60], [900, 60],
    ];
    for (const [score, percent] of cases) expect(getTrustScoreDiscount(BANDS, score)?.percentage).toBe(percent);
    expect(getTrustScoreDiscount(BANDS, undefined as any)?.percentage).toBe(0);
  });
  it("is null until the server's numbers have loaded", () => {
    expect(getTrustScoreDiscount(null, 100)).toBeNull();
  });
});

describe("deposit bands come from the replacement value, not the ShareCoin tier", () => {
  it("$500 and over is the top band", () => {
    expect(depositBandFor(BANDS, 499)?.band).toBe(3);
    expect(depositBandFor(BANDS, 500)?.band).toBe(4);
    expect(depositBandFor(BANDS, 1250)?.band).toBe(4);
  });
  it("shows nothing until the numbers load", () => {
    expect(depositBandFor(null, 100)).toBeNull();
    expect(calculateSecurityDeposit(null, 100, 0)).toBeNull();
    expect(borrowTrustDepositQuote(null, { replacementValue: 100 }, 0)).toBeNull();
  });
});

describe("borrowTrustDepositQuote", () => {
  const dress = { replacementValue: 650 };
  it("applies the trust level discount to the base deposit (value x band %), as the server does", () => {
    // 650 is in the 40% band: 260.
    expect(borrowTrustDepositQuote(BANDS, dress, 0)).toEqual({ base: 260, amount: 260, discountPercentage: 0 });
    expect(borrowTrustDepositQuote(BANDS, dress, 60)).toEqual({ base: 260, amount: 234, discountPercentage: 10 });
    expect(borrowTrustDepositQuote(BANDS, dress, 200)).toEqual({ base: 260, amount: 208, discountPercentage: 20 });
    expect(borrowTrustDepositQuote(BANDS, dress, 350)).toEqual({ base: 260, amount: 156, discountPercentage: 40 });
    expect(borrowTrustDepositQuote(BANDS, dress, 500)).toEqual({ base: 260, amount: 104, discountPercentage: 60 });
  });
  it("treats a missing trust score as a Newcomer", () => {
    expect(borrowTrustDepositQuote(BANDS, dress, null)).toEqual({ base: 260, amount: 260, discountPercentage: 0 });
  });
  it("never goes below the $5 floor, and shows no discount when the floor applies", () => {
    expect(borrowTrustDepositQuote(BANDS, { replacementValue: 25 }, 500)).toEqual({ base: 5, amount: 5, discountPercentage: 0 });
  });
  it("is the same for a Fair item as for a Good one: condition does not shift the band", () => {
    // The quote takes only the value; there is no condition or tier input at all.
    expect(borrowTrustDepositQuote(BANDS, { replacementValue: 350 }, 0)?.base).toBe(105);
  });
  it("has no deposit for an item with no value", () => {
    expect(borrowTrustDepositQuote(BANDS, {}, 0)).toBeNull();
    expect(borrowTrustDepositQuote(BANDS, { replacementValue: null }, 0)).toBeNull();
  });
});

describe("calculateSecurityDeposit", () => {
  it("takes the trust score in points and discounts by its level", () => {
    const result = calculateSecurityDeposit(BANDS, 650, 350);
    expect(result).toMatchObject({ baseDeposit: 260, discountPercentage: 40, finalDeposit: 156, trustScore: 350 });
  });
});
