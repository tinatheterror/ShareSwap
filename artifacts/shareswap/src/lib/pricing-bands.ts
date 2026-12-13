import { useQuery } from "@tanstack/react-query";
import { holdsEnabled } from "@/lib/holds-flag";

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
  trustDepositLevels: { minScore: number; name: string; discountPercent: number }[];
  shareCoins: {
    ranges: { label: string; tier: number }[];
    tierDropConditions: string[];
    byTier: Record<string, number>;
  };
  borrowRentCap: number;
  /** The borrow deposit rule and fee rates: held up to maxHeldDays, charged beyond; a charge carries a fee (Stripe cost x markup). */
  borrowDeposit: { maxHeldDays: number; stripePercent: number; stripeFixed: number; markup: number; roundUpTo: number };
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

export type DepositMode = "authorization" | "refundable_charge";

/** The days a borrow runs, return date minus start date (at least 1): the server's count, which decides whether the deposit is held or charged. */
export function borrowRuleDays(start: Date | string | null | undefined, end: Date | string | null | undefined, now: Date = new Date()): number {
  if (!end) return 1;
  const from = start ? new Date(start).getTime() : now.getTime();
  const days = Math.ceil((new Date(end).getTime() - from) / (24 * 3_600_000));
  return Math.max(1, Number.isFinite(days) ? days : 1);
}

/** How a borrow's deposit is taken: held for 1 to maxHeldDays days, charged (and refunded) beyond that. Null until the numbers have loaded. */
export function borrowDepositMode(bands: PricingBands | null, days: number): DepositMode | null {
  if (!bands) return null;
  if (!holdsEnabled()) return "refundable_charge"; // holds are off (lib/holds-flag.ts): every in-app deposit is a charge
  return days <= bands.borrowDeposit.maxHeldDays ? "authorization" : "refundable_charge";
}

/**
 * THE processing fee, in dollars, on a payment of `totalCharged` (borrows and rentals share it): Stripe's fee on the one payment (the fee
 * included) times the markup, rounded up. The same rule the server charges by (processingFeeFor in deposit-bands.ts), shown before anything
 * is charged. Null until the numbers have loaded.
 */
export function processingFeeFor(bands: PricingBands | null, totalCharged: number): number | null {
  if (!bands) return null;
  if (!(totalCharged > 0)) return 0;
  const { stripePercent, stripeFixed, markup, roundUpTo } = bands.borrowDeposit;
  const cost = (stripePercent * totalCharged + stripeFixed) / (1 - stripePercent);
  return Math.round(Math.ceil((cost * markup) / roundUpTo - 1e-9) * roundUpTo * 100) / 100;
}

/** The processing fee on a borrow deposit: none for a hold; for a charge, processingFeeFor(deposit). Null until loaded. */
export function borrowDepositFee(bands: PricingBands | null, deposit: number, days: number): number | null {
  const mode = borrowDepositMode(bands, days);
  if (!bands || !mode) return null;
  if (mode === "authorization") return 0;
  return processingFeeFor(bands, deposit);
}
