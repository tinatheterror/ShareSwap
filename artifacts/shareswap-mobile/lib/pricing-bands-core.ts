import { holdsEnabled } from "./holdsFlag";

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
  /** Highest first. */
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
  if (!holdsEnabled()) return "refundable_charge"; // holds are off (lib/holdsFlag.ts): every in-app deposit is a charge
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
