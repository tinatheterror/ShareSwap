import { useQuery } from "@tanstack/react-query";

/**
 * The money tables for borrowing, renting and ShareCoin tiers. They live on the server (api-server deposit-bands.ts and
 * replacement-value.ts) and arrive from GET /api/pricing-bands; the app keeps no copy of them. Until they have loaded there are no
 * numbers to show: the calculators return null and the screens show a dash.
 */
export type PricingBands = {
  depositBands: { band: number; min: number; max: number | null; borrowDepositPercent: number; rentalDepositPercent: number }[];
  categoryRentalRates: Record<string, number>;
  defaultRentalRate: number;
  floors: { borrowDeposit: number; rentalDeposit: number; weeklyRate: number };
  rentalDiscounts: { minDays: number; percent: number; label: string }[];
  processingFeeRate: number;
  trustDepositLevels: { minScore: number; name: string; discountPercent: number }[];
  shareCoins: {
    ranges: { label: string; tier: number }[];
    tierDropConditions: string[];
    byTier: Record<string, number>;
  };
  borrowRentCap: number;
};

let current: PricingBands | null = null;

export function setPricingBands(bands: PricingBands | null) {
  current = bands;
}

export function getPricingBands(): PricingBands | null {
  return current;
}

/** Loads the tables once (they only change with a server release) and re-renders the caller when they arrive. */
export function usePricingBands(): PricingBands | null {
  const { data } = useQuery<PricingBands>({ queryKey: ["/api/pricing-bands"], staleTime: Infinity, gcTime: Infinity });
  if (data && data !== current) current = data;
  return data ?? current;
}

/** The deposit band (1-4) of a replacement value. Not shifted by condition: the AI value already prices the condition in. */
export function depositBandFor(value: number, bands: PricingBands | null = current) {
  if (!bands) return null;
  return bands.depositBands.find((b) => value >= b.min && (b.max === null || value < b.max)) ?? bands.depositBands[0] ?? null;
}

/** The ShareCoin tier of an original price range and condition (Fair and Well Loved drop one tier, never below 1). */
export function shareCoinTierFor(originalValue: string | null | undefined, condition: string | null | undefined, bands: PricingBands | null = current): number | null {
  if (!bands) return null;
  const range = bands.shareCoins.ranges.find((r) => r.label === originalValue);
  if (!range) return null;
  return bands.shareCoins.tierDropConditions.includes(condition ?? "") ? Math.max(1, range.tier - 1) : range.tier;
}

/** The original price ranges, as the server lists them (in order). */
export function originalValueRanges(bands: PricingBands | null = current): string[] {
  return bands?.shareCoins.ranges.map((r) => r.label) ?? [];
}

export function shareCoinsForTierFromBands(tier: number | null, bands: PricingBands | null = current): number | null {
  if (!bands || tier === null) return null;
  return bands.shareCoins.byTier[String(tier)] ?? null;
}
