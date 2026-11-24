// The owner's "original price" range, and what it is used for. It is the owner's own figure and it never touches the AI value:
//
//  1. It sets the ShareCoin tier (with the item's condition), and so what the item is worth in ShareCoins. Owners can over- or
//     under-price freely; it is only a rough size class.
//  2. It is the starting point for the replacement-value FALLBACK, when the AI is not sure enough (item-valuation.ts).
//
// The AI replacement value (borrow and rent only) never decides a ShareCoin tier, and this range never decides a deposit band.

export const ORIGINAL_VALUE_RANGES = ["Under $50", "$50–$199", "$200–$499", "$500+"] as const;
export type OriginalValueRange = (typeof ORIGINAL_VALUE_RANGES)[number];

/** The ShareCoin tier of each range, before the condition adjustment. */
const RANGE_TIERS: Record<OriginalValueRange, number> = {
  "Under $50": 1,
  "$50–$199": 2,
  "$200–$499": 3,
  "$500+": 4,
};

/** The middle of each range, used for the replacement-value fallback ($500+ has no top, so it is set at 1,250). */
export const VALUE_RANGE_MIDPOINTS: Record<OriginalValueRange, number> = {
  "Under $50": 25,
  "$50–$199": 125,
  "$200–$499": 350,
  "$500+": 1250,
};

/** Items in these conditions are a ShareCoin tier lower (never below tier 1). */
export const SHARECOIN_TIER_DROP_CONDITIONS = ["Fair", "Well Loved"] as const;

export function isOriginalValueRange(value: unknown): value is OriginalValueRange {
  return typeof value === "string" && (ORIGINAL_VALUE_RANGES as readonly string[]).includes(value);
}

/** The middle of the owner's range, or null when it is not one of the four ranges. */
export function getValueRangeMidpoint(originalValue: string | null | undefined): number | null {
  return isOriginalValueRange(originalValue) ? VALUE_RANGE_MIDPOINTS[originalValue] : null;
}

/**
 * The ShareCoin tier (1-4): from the owner's original price range, one lower for Fair and Well Loved. The web and mobile list-an-item
 * forms read the same table from GET /api/pricing-bands, so they never work it out differently from the server.
 */
export function shareCoinTierForRange(originalValue: string | null | undefined, condition?: string | null): number | null {
  if (!isOriginalValueRange(originalValue)) return null;
  let tier = RANGE_TIERS[originalValue];
  if ((SHARECOIN_TIER_DROP_CONDITIONS as readonly string[]).includes(condition ?? "")) tier = Math.max(1, tier - 1);
  return tier;
}

/** For GET /api/pricing-bands. */
export function shareCoinTiersPayload() {
  return {
    ranges: ORIGINAL_VALUE_RANGES.map((label) => ({ label, tier: RANGE_TIERS[label] })),
    tierDropConditions: SHARECOIN_TIER_DROP_CONDITIONS,
  };
}
