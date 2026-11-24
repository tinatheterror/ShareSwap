// Rental rate and security deposit, from the numbers the server publishes (lib/pricing-bands.ts). The server's rental-pricing.ts
// is what actually charges; this only shows the same figures first. Nothing here is a table of its own, and every function returns
// null until the server's numbers have loaded.
import type { PricingBands } from "./pricing-bands-core";
import { depositBandFor } from "./deposit-calculator";

export interface RentalPriceResult {
  days: number;
  weeklyRate: number;
  dailyRate: number;
  subtotal: number;
  discountPct: number;
  discountAmount: number;
  total: number;
}

/** The weekly rate an item worth `itemValue` in `category` starts at (the owner can change it). */
export function defaultWeeklyRate(bands: PricingBands | null, itemValue: number, category: string | null | undefined): number | null {
  if (!bands || !(itemValue > 0)) return null;
  const rate = bands.categoryRentalRates[category || ""] ?? bands.defaultRentalRate;
  return Math.max(bands.floors.weeklyRate, Math.round(itemValue * rate));
}

/** A deposit is never more than the item is worth. */
export function capDepositAtValue(deposit: number, itemValue: number): number {
  return Math.max(1, Math.min(deposit, itemValue));
}

/** The rental security deposit an item worth `itemValue` starts at: its deposit band's share, never more than the item is worth. */
export function defaultRentalDeposit(bands: PricingBands | null, itemValue: number): number | null {
  if (!bands || !(itemValue > 0)) return null;
  const band = depositBandFor(bands, itemValue);
  if (!band) return null;
  return capDepositAtValue(Math.max(bands.floors.rentalDeposit, Math.round(itemValue * band.rentalDepositPercent)), itemValue);
}

export function getDiscountPct(bands: PricingBands | null, days: number): number {
  return bands?.rentalDiscounts.find((d) => days >= d.minDays)?.percent ?? 0;
}

export function getDiscountLabel(bands: PricingBands | null, days: number): string {
  return bands?.rentalDiscounts.find((d) => days >= d.minDays)?.label ?? "";
}

export function calculateRentalPrice(bands: PricingBands | null, weeklyRate: number, rentalDays: number): RentalPriceResult | null {
  if (!bands) return null;
  const days = Math.max(1, rentalDays);
  const dailyRate = weeklyRate / 7;
  const subtotal = Math.round(dailyRate * days * 100) / 100;
  const discountPct = getDiscountPct(bands, days);
  const discountAmount = Math.round(subtotal * discountPct) / 100;
  const total = Math.round((subtotal - discountAmount) * 100) / 100;
  return { days, weeklyRate, dailyRate, subtotal, discountPct, discountAmount, total };
}

/** The processing fee on a rental charge plus its deposit. */
export function processingFee(bands: PricingBands | null, rentalTotal: number, deposit: number): number | null {
  if (!bands) return null;
  return Math.round((rentalTotal + deposit) * bands.processingFeeRate * 100) / 100;
}
