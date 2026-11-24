import { formatMoney } from "./money";
import { depositBandFor, getPricingBands, type PricingBands } from "./pricing-bands";

// Trust-Based Security Deposit Calculator. Every percentage, floor and trust-level discount comes from the server
// (GET /api/pricing-bands, via lib/pricing-bands.ts); nothing is written down here. The API works out the amount actually held.

export interface DepositCalculation {
  baseDeposit: number;
  trustDiscount: number;
  discountPercentage: number;
  finalDeposit: number;
  trustScore: number;
}

/** The discount for a trust score (points, not a percentage): its level's discount. Null until the tables have loaded. */
export function getTrustScoreDiscount(trustScore: number, bands: PricingBands | null = getPricingBands()): { discount: number; percentage: number } | null {
  if (!bands) return null;
  const level = bands.trustDepositLevels.find((l) => (trustScore || 0) >= l.minScore);
  const percentage = level?.discountPercent ?? 0;
  return { discount: percentage / 100, percentage };
}

/**
 * The borrow Trust Deposit for an item worth `replacementValue` (its AI value, or the fallback): the value's deposit band share, then the
 * borrower's trust-level discount, never under the floor. Null until the tables have loaded, or when the item has no value.
 */
export function calculateSecurityDeposit(
  replacementValue: number | null | undefined,
  trustScore: number = 0, // the borrower's trust score in points; its level sets the discount
  bands: PricingBands | null = getPricingBands(),
): DepositCalculation | null {
  const value = Number(replacementValue);
  if (!bands || !(value > 0)) return null;
  const band = depositBandFor(value, bands);
  if (!band) return null;
  const floor = bands.floors.borrowDeposit;
  const baseDeposit = Math.max(floor, Math.round(value * band.borrowDepositPercent));

  // At the floor already: no discount applies
  if (baseDeposit <= floor) {
    return { baseDeposit: floor, trustDiscount: 0, discountPercentage: 0, finalDeposit: floor, trustScore };
  }
  const { discount, percentage } = getTrustScoreDiscount(trustScore, bands)!;
  const discountedAmount = Math.round(baseDeposit - baseDeposit * discount);
  const finalDeposit = Math.max(floor, discountedAmount);
  // If the floor kicked in, the discount wasn't actually applied
  const floored = finalDeposit === floor && discountedAmount < floor;
  return {
    baseDeposit,
    trustDiscount: floored ? 0 : Math.round(baseDeposit * discount),
    discountPercentage: floored ? 0 : percentage,
    finalDeposit,
    trustScore,
  };
}

export function formatDeposit(amount: number): string {
  return formatMoney(amount);
}
