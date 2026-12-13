import { describe, expect, it, vi } from "vitest";
import { borrowDepositFee, borrowDepositMode, borrowRuleDays, depositBandFor, processingFeeFor, shareCoinTierFor, shareCoinsForTierFromBands } from "./pricing-bands";
import { TEST_BANDS as bands } from "./test-bands";
// These tests are about the hold wording and rules, so holds are ON here; HOLDS_ENABLED is false for launch (lib/holds-flag.ts). The flag-off behaviour is in holds-off.test.tsx.
vi.mock("@/lib/holds-flag", () => ({ HOLDS_ENABLED: true, holdsEnabled: () => true }));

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

// The borrow deposit: held for 1-3 days (no fee), charged for 4 days or more with Stripe's cost + 25% as a processing fee (one payment).
describe("borrow deposit rule and processing fee, as the server charges them", () => {
  it("1 to 3 days is a hold, 4 or more a refundable charge, and null until the numbers load", () => {
    expect([1, 2, 3].map((d) => borrowDepositMode(bands, d))).toEqual(["authorization", "authorization", "authorization"]);
    expect([4, 5, 6, 14].map((d) => borrowDepositMode(bands, d))).toEqual(["refundable_charge", "refundable_charge", "refundable_charge", "refundable_charge"]);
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
    for (const deposit of [5, 20, 63, 400]) expect(borrowDepositFee(bands, deposit, 3)).toBe(0);
    const table: [number, number][] = [[5, 0.6], [20, 1.15], [40, 1.9], [63, 2.75], [105, 4.35], [150, 6], [250, 9.75], [400, 15.35]];
    for (const [deposit, fee] of table) expect(borrowDepositFee(bands, deposit, 5)).toBe(fee);
    expect(borrowDepositFee(null, 63, 5)).toBeNull();
    expect(borrowDepositFee(bands, 0, 5)).toBe(0);
  });
});

// The one processing fee, mirrored from the server (deposit-bands.ts processingFeeFor): the same table the server's test asserts.
describe("the one processing fee, for borrows and rentals", () => {
  it("matches the server: Stripe cost + 25%, rounded up to 5 cents, on the total charged", () => {
    const table: [number, number][] = [[5, 0.6], [20, 1.15], [40, 1.9], [63, 2.75], [70, 3], [105, 4.35], [163, 6.5], [250, 9.75], [400, 15.35]];
    for (const [total, fee] of table) expect(processingFeeFor(bands, total)).toBe(fee);
    expect(processingFeeFor(bands, 0)).toBe(0);
    expect(processingFeeFor(null, 70)).toBeNull();
  });
  it("a borrow's deposit fee is the same function, and a hold has none", () => {
    expect(borrowDepositFee(bands, 105, 5)).toBe(processingFeeFor(bands, 105));
    expect(borrowDepositFee(bands, 105, 3)).toBe(0);
  });
});
