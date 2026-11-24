/**
 * The ShareCoin value of an item by ShareCoin tier. Every band is a single value (min === max), so the value is fixed by the tier and
 * nothing else: no AI call, no brand or category adjustments. The tier itself comes only from the owner's original price range and
 * the item's condition (see replacement-value.ts).
 */
const TIER_BANDS: Record<number, { min: number; max: number }> = {
  1: { min: 5, max: 5 },
  2: { min: 10, max: 10 },
  3: { min: 20, max: 20 },
  4: { min: 40, max: 40 },
};

export function getTierBand(tier: number): { min: number; max: number } {
  return TIER_BANDS[tier] || TIER_BANDS[1];
}

export function shareCoinsForTier(tier: number): number {
  return getTierBand(tier).min;
}

/** For GET /api/pricing-bands. */
export function shareCoinsByTierPayload(): Record<number, number> {
  return Object.fromEntries(Object.keys(TIER_BANDS).map((tier) => [tier, shareCoinsForTier(Number(tier))]));
}
