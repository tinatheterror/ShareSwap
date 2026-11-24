import { describe, expect, it } from "vitest";
import { calculateSecurityDeposit, getTrustScoreDiscount } from "./deposit-calculator";
import { TEST_BANDS as bands } from "./test-bands";

// The discounts and percentages come from the server's tables (GET /api/pricing-bands), never from the app.
describe("trust level discounts", () => {
  it("Newcomer 0, Neighbour 10, Trusted Member 20, Community Pillar 40, ShareSwap Champion 60, at each boundary", () => {
    const cases: [number, number][] = [
      [0, 0], [49, 0], [50, 10], [149, 10], [150, 20], [299, 20], [300, 40], [499, 40], [500, 60], [900, 60],
    ];
    for (const [score, percent] of cases) expect(getTrustScoreDiscount(score, bands)!.percentage).toBe(percent);
    expect(getTrustScoreDiscount(undefined as any, bands)!.percentage).toBe(0);
  });

  it("has no discount to give before the server's tables have loaded", () => {
    expect(getTrustScoreDiscount(500, null)).toBeNull();
  });
});

describe("calculateSecurityDeposit", () => {
  it("takes the item's replacement value and the trust score in points, and discounts by its level", () => {
    // $650 is in the 40% band: base $260; a 350-point Community Pillar gets 40% off.
    expect(calculateSecurityDeposit(650, 350, bands)).toMatchObject({ baseDeposit: 260, discountPercentage: 40, finalDeposit: 156, trustScore: 350 });
  });

  it("uses the band of the value, at each boundary: under $50 10%, $50-199 20%, $200-499 30%, $500+ 40%", () => {
    expect(calculateSecurityDeposit(49, 0, bands)!.baseDeposit).toBe(5);
    expect(calculateSecurityDeposit(50, 0, bands)!.baseDeposit).toBe(10);
    expect(calculateSecurityDeposit(199, 0, bands)!.baseDeposit).toBe(40);
    expect(calculateSecurityDeposit(200, 0, bands)!.baseDeposit).toBe(60);
    expect(calculateSecurityDeposit(499, 0, bands)!.baseDeposit).toBe(150);
    expect(calculateSecurityDeposit(500, 0, bands)!.baseDeposit).toBe(200);
    expect(calculateSecurityDeposit(1250, 0, bands)!.baseDeposit).toBe(500);
  });

  it("is the same for a $300 and a $650 item as the server works it out ($300 is band 3, $650 band 4: there is no $300+ special case)", () => {
    expect(calculateSecurityDeposit(300, 0, bands)!.baseDeposit).toBe(90);
    expect(calculateSecurityDeposit(650, 0, bands)!.baseDeposit).toBe(260);
  });

  it("never goes under the $5 floor, and the discount does not apply at the floor", () => {
    expect(calculateSecurityDeposit(10, 500, bands)).toMatchObject({ finalDeposit: 5, discountPercentage: 0 });
  });

  it("gives nothing before the tables load, or for an item with no value", () => {
    expect(calculateSecurityDeposit(100, 0, null)).toBeNull();
    expect(calculateSecurityDeposit(null, 0, bands)).toBeNull();
    expect(calculateSecurityDeposit(0, 0, bands)).toBeNull();
  });
});
