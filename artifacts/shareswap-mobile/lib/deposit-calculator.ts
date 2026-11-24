// The borrow Trust Deposit, from the numbers the server publishes (lib/pricing-bands.ts). It mirrors the server's
// computeAuthoritativeBorrowDeposit, which decides what is actually held or charged. The deposit comes from the item's REPLACEMENT VALUE
// (the AI's value, or the fallback) and that value's deposit band: never from the owner's price range or the ShareCoin tier, and
// condition does not move the band. Every function returns null until the server's numbers have loaded.
import type { PricingBands } from "./pricing-bands-core";

export interface DepositCalculation {
  baseDeposit: number;
  trustDiscount: number;
  discountPercentage: number;
  finalDeposit: number;
  trustScore: number;
}

/** The band a value falls in (under 50, 50-199, 200-499, 500+ as the server lists them). */
export function depositBandFor(bands: PricingBands | null, value: number) {
  return bands?.depositBands.find((b) => value >= b.min && (b.max === null || value < b.max)) ?? null;
}

/** The discount for a trust score (points, not a percentage): its level's discount. */
export function getTrustScoreDiscount(bands: PricingBands | null, trustScore: number): { discount: number; percentage: number } | null {
  if (!bands) return null;
  const level = bands.trustDepositLevels.find((l) => (trustScore || 0) >= l.minScore);
  const percentage = level?.discountPercent ?? 0;
  return { discount: percentage / 100, percentage };
}

/** The Trust Deposit before any trust discount, for an item worth `value`. */
export function borrowDepositBase(bands: PricingBands | null, value: number): number | null {
  const band = depositBandFor(bands, value);
  if (!bands || !band || !(value > 0)) return null;
  return Math.max(bands.floors.borrowDeposit, Math.round(value * band.borrowDepositPercent));
}

export function calculateSecurityDeposit(bands: PricingBands | null, replacementValue: number, trustScore = 0): DepositCalculation | null {
  const base = borrowDepositBase(bands, replacementValue);
  const trust = getTrustScoreDiscount(bands, trustScore);
  if (base === null || !trust || !bands) return null;
  const floor = bands.floors.borrowDeposit;
  if (base <= floor) return { baseDeposit: base, trustDiscount: 0, discountPercentage: 0, finalDeposit: floor, trustScore };
  const discounted = Math.round(base * (1 - trust.percentage / 100));
  const finalDeposit = Math.max(floor, discounted);
  const floored = finalDeposit === floor && discounted < floor;
  return {
    baseDeposit: base,
    trustDiscount: floored ? 0 : Math.round(base * trust.discount),
    discountPercentage: floored ? 0 : trust.percentage,
    finalDeposit,
    trustScore,
  };
}

export interface TrustDepositQuote {
  /** Before the trust score discount. */
  base: number;
  /** What the borrower pays. */
  amount: number;
  /** 0 when there is no discount. */
  discountPercentage: number;
}

/** The Trust Deposit a borrower pays for an item, as the item card shows it. Null when the item has no value or the numbers have not loaded. */
export function borrowTrustDepositQuote(
  bands: PricingBands | null,
  item: { replacementValue?: number | string | null },
  trustScore: number | null | undefined,
): TrustDepositQuote | null {
  const value = Number(item.replacementValue);
  const calc = calculateSecurityDeposit(bands, value, trustScore ?? 0);
  if (!calc) return null;
  const amount = calc.finalDeposit;
  return { base: calc.baseDeposit, amount, discountPercentage: amount < calc.baseDeposit ? calc.discountPercentage : 0 };
}
