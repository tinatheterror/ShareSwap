import { formatMoney } from "./money";
import { depositBandFor, getPricingBands, type PricingBands } from "./pricing-bands";

// Rental Rate and Security Deposit Calculator. The category rates, deposit bands, floors and long-rental discounts all come from the
// server (GET /api/pricing-bands, via lib/pricing-bands.ts); nothing is written down here. They return null until the tables have
// loaded, and the screens show a dash. The server still works out every amount that is charged.

export interface RentalRateCalculation {
  weeklyRate: number;
  dailyRate: number;
  categoryPercentage: number;
  itemValue: number;
}

export interface RentalDepositCalculation {
  deposit: number;
  depositPercentage: number;
  itemValue: number;
}

/** The weekly rate an item worth `itemValue` (its replacement value) starts at, by category. */
export function calculateRentalRate(
  itemValue: number,
  category: string | null | undefined,
  bands: PricingBands | null = getPricingBands(),
): RentalRateCalculation | null {
  if (!bands || !(itemValue > 0)) return null;
  const rate = bands.categoryRentalRates[category || ""] ?? bands.defaultRentalRate;
  const weeklyRate = Math.max(bands.floors.weeklyRate, Math.round(itemValue * rate));
  const dailyRate = Math.max(1, Math.round(weeklyRate / 7));
  return { weeklyRate, dailyRate, categoryPercentage: rate * 100, itemValue };
}

/** The rental security deposit an item worth `itemValue` starts at: its deposit band's share, never more than the item is worth. */
export function calculateRentalDeposit(
  itemValue: number,
  bands: PricingBands | null = getPricingBands(),
): RentalDepositCalculation | null {
  if (!bands || !(itemValue > 0)) return null;
  const band = depositBandFor(itemValue, bands);
  if (!band) return null;
  const deposit = Math.min(itemValue, Math.max(bands.floors.rentalDeposit, Math.round(itemValue * band.rentalDepositPercent)));
  return { deposit, depositPercentage: band.rentalDepositPercent * 100, itemValue };
}

export function validateRentalRate(
  suggestedRate: number,
  userRate: number
): { isValid: boolean; warning: string | null; percentageDiff: number } {
  const percentageDiff = ((userRate - suggestedRate) / suggestedRate) * 100;

  if (userRate < 1) {
    return {
      isValid: false,
      warning: "Rental rate must be at least $1",
      percentageDiff,
    };
  }

  if (Math.abs(percentageDiff) > 30) {
    const direction = percentageDiff > 0 ? "higher" : "lower";
    return {
      isValid: true,
      warning: `Your rate is ${Math.abs(Math.round(percentageDiff))}% ${direction} than the suggested rate`,
      percentageDiff,
    };
  }

  return {
    isValid: true,
    warning: null,
    percentageDiff,
  };
}

export function validateRentalDeposit(
  suggestedDeposit: number,
  userDeposit: number
): { isValid: boolean; warning: string | null; percentageDiff: number } {
  const percentageDiff = ((userDeposit - suggestedDeposit) / suggestedDeposit) * 100;

  const minDeposit = Math.round(suggestedDeposit * 0.5);
  const maxDeposit = Math.round(suggestedDeposit * 1.5);

  if (userDeposit < minDeposit || userDeposit > maxDeposit) {
    return {
      isValid: false,
      warning: `Deposit must be between $${minDeposit} and $${maxDeposit}`,
      percentageDiff,
    };
  }

  return {
    isValid: true,
    warning: null,
    percentageDiff,
  };
}

export function formatCurrency(amount: number): string {
  return formatMoney(amount);
}

// --- Duration-based discount calculator (dollar rentals only) ---

export interface RentalPriceResult {
  days: number;
  weeklyRate: number;
  dailyRate: number;
  subtotal: number;
  discountPct: number;
  discountAmount: number;
  total: number;
}

export function getDiscountPct(days: number, bands: PricingBands | null = getPricingBands()): number | null {
  if (!bands) return null;
  return bands.rentalDiscounts.find((d) => days >= d.minDays)?.percent ?? 0;
}

export function getDiscountLabel(days: number, bands: PricingBands | null = getPricingBands()): string {
  return bands?.rentalDiscounts.find((d) => days >= d.minDays)?.label ?? "";
}

export function calculateRentalPrice(weeklyRate: number, rentalDays: number, bands: PricingBands | null = getPricingBands()): RentalPriceResult | null {
  const discountPct = getDiscountPct(Math.max(1, rentalDays), bands);
  if (discountPct === null) return null;
  const days = Math.max(1, rentalDays);
  const dailyRate = weeklyRate / 7;
  const subtotal = Math.round(dailyRate * days * 100) / 100;
  const discountAmount = Math.round(subtotal * discountPct) / 100;
  const total = Math.round((subtotal - discountAmount) * 100) / 100;
  return { days, weeklyRate, dailyRate, subtotal, discountPct, discountAmount, total };
}
