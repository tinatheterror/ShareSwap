/**
 * The numbers behind every price the app shows before the server charges anything: deposit bands, rental rates, discounts, trust
 * levels and ShareCoin tiers. They come from GET /api/pricing-bands (see pricing-bands.ts); the app keeps no copy of these tables, so it
 * can never disagree with the server. Until they have loaded the calculators return null and the screens show "—".
 */
export type PricingBands = {
  depositBands: { band: number; min: number; max: number | null; borrowDepositPercent: number; rentalDepositPercent: number }[];
  categoryRentalRates: Record<string, number>;
  defaultRentalRate: number;
  floors: { borrowDeposit: number; rentalDeposit: number; weeklyRate: number };
  /** Longest first. */
  rentalDiscounts: { minDays: number; percent: number; label: string }[];
  processingFeeRate: number;
  /** Highest first. */
  trustDepositLevels: { minScore: number; name: string; discountPercent: number }[];
  shareCoins: {
    ranges: { label: string; tier: number }[];
    tierDropConditions: string[];
    byTier: Record<string, number>;
  };
  borrowRentCap: number;
};

/** The original price ranges, as the server lists them. */
export function originalValueRanges(bands: PricingBands | null): string[] {
  return bands ? bands.shareCoins.ranges.map((r) => r.label) : [];
}

/**
 * The ShareCoin tier (1-4): from the owner's original price range, one lower for Fair and Well Loved. Same table, same rule as the
 * server's shareCoinTierForRange. Null until the numbers have loaded, or for a range the server does not list.
 */
export function shareCoinTier(bands: PricingBands | null, originalValue: string, condition: string): number | null {
  const range = bands?.shareCoins.ranges.find((r) => r.label === originalValue);
  if (!bands || !range) return null;
  return bands.shareCoins.tierDropConditions.includes(condition) ? Math.max(1, range.tier - 1) : range.tier;
}

/** What a ShareCoin tier is worth in ShareCoins. */
export function shareCoinsForTier(bands: PricingBands | null, tier: number): number | null {
  const coins = bands?.shareCoins.byTier[String(tier)];
  return typeof coins === "number" ? coins : null;
}
