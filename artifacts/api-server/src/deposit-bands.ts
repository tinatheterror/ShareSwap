// The one place the money tables for borrowing and renting are written down. Nothing else (the apps included) keeps a copy: the apps read
// these numbers from GET /api/pricing-bands, and every charge is worked out here by the server.
//
// All of it starts from the item's REPLACEMENT VALUE (the AI's current market value, or the fallback; see item-valuation.ts). A
// "deposit band" is the value's own size class. It is separate from the ShareCoin tier, which comes only from the owner's original price
// range and the item's condition (replacement-value.ts), and it is not shifted by condition: the AI already prices the condition in.

export type DepositBand = 1 | 2 | 3 | 4;

/** The band for a value (in the item's currency): under 50, 50-199, 200-499, 500 and over. */
export const DEPOSIT_BAND_BOUNDARIES: ReadonlyArray<{ band: DepositBand; min: number; max: number }> = [
  { band: 1, min: 0, max: 50 },
  { band: 2, min: 50, max: 200 },
  { band: 3, min: 200, max: 500 },
  { band: 4, min: 500, max: Infinity },
];

/** Borrow Trust Deposit: this share of the value, before the borrower's trust discount. */
export const BORROW_DEPOSIT_PERCENT: Record<DepositBand, number> = { 1: 0.1, 2: 0.2, 3: 0.3, 4: 0.4 };
/** Rental security deposit: this share of the value. Trust levels do not discount it. */
export const RENTAL_DEPOSIT_PERCENT: Record<DepositBand, number> = { 1: 0.25, 2: 0.3, 3: 0.35, 4: 0.4 };

/** Weekly rental rate: this share of the value, by the item's category. */
export const CATEGORY_RENTAL_RATES: Record<string, number> = {
  "Baby & Kids": 0.05,
  Electronics: 0.07,
  "Tools & Equipment": 0.06,
  "Home & Kitchen": 0.05,
  "Clothing & Accessories": 0.08,
  "Hobbies & Collectibles": 0.04,
};
export const DEFAULT_RENTAL_RATE = 0.05;

export const BORROW_DEPOSIT_FLOOR = 5;
export const RENTAL_DEPOSIT_FLOOR = 10;
export const WEEKLY_RATE_FLOOR = 3;
export const PROCESSING_FEE_RATE = 0.03;

/** Long-rental discounts, longest first: 28 days or more 20% off, 14 or more 10% off. */
export const RENTAL_DISCOUNTS: ReadonlyArray<{ minDays: number; percent: number; label: string }> = [
  { minDays: 28, percent: 20, label: "20% off — monthly rate" },
  { minDays: 14, percent: 10, label: "10% off — multi-week" },
];

export function depositBandForValue(value: number): DepositBand {
  for (const boundary of DEPOSIT_BAND_BOUNDARIES) {
    if (value >= boundary.min && value < boundary.max) return boundary.band;
  }
  return 1;
}

/** The borrow Trust Deposit before any trust discount. */
export function borrowDepositBase(value: number): number {
  return Math.max(BORROW_DEPOSIT_FLOOR, Math.round(value * BORROW_DEPOSIT_PERCENT[depositBandForValue(value)]));
}

/** What the rental security deposit starts as for an item worth `value`. It can never be more than the item is worth. */
export function defaultRentalDeposit(value: number): number {
  const formula = Math.max(RENTAL_DEPOSIT_FLOOR, Math.round(value * RENTAL_DEPOSIT_PERCENT[depositBandForValue(value)]));
  return capDepositAtValue(formula, value);
}

/** A deposit (the owner's or the default) is never more than the item's replacement value. */
export function capDepositAtValue(deposit: number, value: number): number {
  return Math.max(1, Math.min(Math.round(deposit * 100) / 100, value));
}

/** What the weekly rental rate starts as for an item worth `value` in `category`. */
export function defaultWeeklyRate(value: number, category: string | null | undefined): number {
  const rate = CATEGORY_RENTAL_RATES[category || ""] ?? DEFAULT_RENTAL_RATE;
  return Math.max(WEEKLY_RATE_FLOOR, Math.round(value * rate));
}

export function rentalDiscountPercent(days: number): number {
  return RENTAL_DISCOUNTS.find((discount) => days >= discount.minDays)?.percent ?? 0;
}

/** The numbers the web and mobile apps use to show prices before the server is asked to charge them. */
export function pricingBandsPayload() {
  return {
    depositBands: DEPOSIT_BAND_BOUNDARIES.map(({ band, min, max }) => ({
      band,
      min,
      max: Number.isFinite(max) ? max : null,
      borrowDepositPercent: BORROW_DEPOSIT_PERCENT[band],
      rentalDepositPercent: RENTAL_DEPOSIT_PERCENT[band],
    })),
    categoryRentalRates: CATEGORY_RENTAL_RATES,
    defaultRentalRate: DEFAULT_RENTAL_RATE,
    floors: { borrowDeposit: BORROW_DEPOSIT_FLOOR, rentalDeposit: RENTAL_DEPOSIT_FLOOR, weeklyRate: WEEKLY_RATE_FLOOR },
    rentalDiscounts: RENTAL_DISCOUNTS,
    processingFeeRate: PROCESSING_FEE_RATE,
  };
}
