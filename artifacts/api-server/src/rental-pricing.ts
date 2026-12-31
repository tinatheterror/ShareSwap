// Authoritative server-side rental pricing.
//
// The tables (category rates, deposit bands, discounts, floors) live in deposit-bands.ts and the apps
// read them from GET /api/pricing-bands, so what a renter sees matches what the server charges. This
// module is the SOURCE OF TRUTH for dollars-and-cents rental pricing — routes.ts must never use
// client-submitted depositAmount/rentalAmount/processingFee for money movement or bookkeeping.

import { atLeastRentalDepositMinimum, capDepositAtValue, defaultRentalDeposit, defaultWeeklyRate, processingFeeFor, rentalDiscountPercent } from "./deposit-bands";

export interface RentalPricingItemInput {
  replacementValue: number | null | undefined;
  category: string | null | undefined;
  securityDeposit: string | number | null | undefined; // lender-set override
  dollarsPrice: string | number | null | undefined; // lender-set weekly rate override
}

export interface RentalPricingResult {
  depositAmount: number;
  rentalAmount: number;
  /** The processing fee when the deposit is HELD: only the rental is charged, so the fee is on the rental alone. */
  processingFee: number;
  /** The processing fee when the deposit is CHARGED (a refundable charge): the fee is on the rental plus the deposit. */
  processingFeeCharged: number;
  days: number;
}

/** The weekly rate of a rental: the lender's own rate when set, otherwise the default for the item's value and category. */
export function rentalWeeklyRate(item: RentalPricingItemInput): number {
  const lenderWeeklyRate = item.dollarsPrice != null ? parseFloat(item.dollarsPrice.toString()) : NaN;
  return Number.isFinite(lenderWeeklyRate) && lenderWeeklyRate > 0 ? lenderWeeklyRate : defaultWeeklyRate(Number(item.replacementValue), item.category || "Home & Kitchen");
}

/**
 * Computes the deposit, rental fee, and processing fee for a rental request, using
 * only server-held data (the item's own pricing fields and the request's finalized
 * date range) — never client-submitted dollar amounts.
 *
 * Returns null if the computed pricing is not a valid positive charge (e.g. missing
 * or corrupt item pricing data), so the caller can reject the request instead of
 * creating a PaymentIntent for an invalid amount.
 */
export function computeAuthoritativeRentalPricing(
  item: RentalPricingItemInput,
  startDate: Date | string | null | undefined,
  endDate: Date | string | null | undefined,
): RentalPricingResult | null {
  // No replacement value, no rental: the value is the AI's (or the fallback), never a default.
  const itemValue = Number(item.replacementValue);
  if (!Number.isFinite(itemValue) || itemValue <= 0) return null;

  // The lender may set their own deposit and weekly rate; the deposit is never more than the item is worth.
  const lenderDeposit = item.securityDeposit != null ? parseFloat(item.securityDeposit.toString()) : NaN;
  // Never below the minimum ($5, the same as a borrow), whatever the owner saved earlier and even if the item is worth less.
  const depositAmount = atLeastRentalDepositMinimum(Number.isFinite(lenderDeposit) && lenderDeposit > 0 ? capDepositAtValue(lenderDeposit, itemValue) : defaultRentalDeposit(itemValue));

  const weeklyRate = rentalWeeklyRate(item);

  const rawDays = startDate && endDate
    ? Math.ceil((new Date(endDate).getTime() - new Date(startDate).getTime()) / (1000 * 60 * 60 * 24))
    : 7;
  const days = Math.max(1, Number.isFinite(rawDays) ? rawDays : 7);

  const dailyRate = weeklyRate / 7;
  const subtotal = Math.round(dailyRate * days * 100) / 100;
  const discountPct = rentalDiscountPercent(days);
  const discountAmount = Math.round(subtotal * discountPct) / 100;
  const rentalAmount = Math.round((subtotal - discountAmount) * 100) / 100;

  // The one processing fee (deposit-bands.ts), on what is actually charged, the same rule as a borrow: a held deposit costs Stripe nothing, so
  // the fee is on the rental alone; a charged (refundable) deposit is charged too, so the fee is on the rental plus the deposit. Either way it is
  // charged with the rental payment and is not refunded if the renter cancels.
  const processingFee = processingFeeFor(rentalAmount);
  const processingFeeCharged = processingFeeFor(rentalAmount + depositAmount);

  if (!Number.isFinite(depositAmount) || depositAmount <= 0) return null;
  if (!Number.isFinite(rentalAmount) || rentalAmount < 0) return null;
  if (!Number.isFinite(processingFee) || processingFee < 0) return null;
  if (!Number.isFinite(processingFeeCharged) || processingFeeCharged < 0) return null;

  return { depositAmount, rentalAmount, processingFee, processingFeeCharged, days };
}
