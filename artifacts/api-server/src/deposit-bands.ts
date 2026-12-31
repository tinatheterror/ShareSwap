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

/** A rental deposit can't be lower than this: the same minimum as a borrow's, even when the item is worth less. */
export const RENTAL_DEPOSIT_MINIMUM = BORROW_DEPOSIT_FLOOR;
export const RENTAL_DEPOSIT_MINIMUM_MESSAGE = `Minimum deposit is $${RENTAL_DEPOSIT_MINIMUM}`;
export const RENTAL_DEPOSIT_TOO_LOW_CODE = "RENTAL_DEPOSIT_TOO_LOW";

/** A rental deposit is never charged below the minimum (an older listing saved lower, or an item worth less than the minimum, is charged the minimum). */
export const atLeastRentalDepositMinimum = (amount: number): number => Math.max(RENTAL_DEPOSIT_MINIMUM, amount);

/**
 * Saving a rentable listing with a deposit the owner typed below the minimum (including 0) is refused. A deposit that was not sent (blank) is not
 * refused: the listing gets the suggested amount. Returns the message to send with a 400, or null.
 */
export function rentalDepositSaveRejection(sent: unknown, isRentable: boolean): string | null {
  if (!isRentable || sent === undefined || sent === null || String(sent).trim() === "") return null;
  const amount = Number(sent);
  return !Number.isFinite(amount) || amount < RENTAL_DEPOSIT_MINIMUM ? RENTAL_DEPOSIT_MINIMUM_MESSAGE : null;
}

// ── The borrow deposit: held for short borrows, charged (and refunded) for longer ones ──────────────────────────────────────────
//
// An in-app borrow of up to MAX_HELD_BORROW_DAYS days (1 to 3) takes its deposit as a card HOLD (an authorization that is released, never
// charged, when the item comes back). A borrow of 4 days or more takes it as a refundable CHARGE. EVERY rental, of any length, takes it as a
// refundable charge in the same payment as the rental and the fee (rentalDepositMode). A hold that is released costs Stripe nothing, so it has no
// processing fee. A charge costs Stripe its fee on the charge and keeps it when the deposit is refunded, so the borrower pays a
// processing fee: Stripe's cost, plus a markup, rounded up. The deposit and the fee are ONE payment (the card is charged deposit + fee
// once), so Stripe's fixed fee is paid once; only the deposit is refunded later (deposit-charge.ts), a partial refund.

/**
 * THE switch for deposit holds. Off for launch: every in-app trust deposit is a refundable charge with the processing fee (what a borrow of 4
 * days or more already is), because a card hold only lasts about a week (Visa online holds ~4d18h) and is not long enough to cover the borrow
 * plus the return and claim buffers. All the hold code stays and runs again when this is true (docs/post-launch.md, "Deposit holds"). The web
 * (lib/holds-flag.ts) and mobile (lib/holdsFlag.ts) apps have the same switch and must be changed together.
 */
export const HOLDS_ENABLED = false;
let holdsOverrideForTests: boolean | null = null;
/** The switch as the code reads it. Tests that exercise the hold mechanics turn it on with setHoldsEnabledForTests. */
export const holdsEnabled = (): boolean => holdsOverrideForTests ?? HOLDS_ENABLED;
export function setHoldsEnabledForTests(value: boolean | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("setHoldsEnabledForTests is for tests only");
  holdsOverrideForTests = value;
}

/** Borrows of this many days or fewer are held (while HOLDS_ENABLED); longer ones are charged. (Rentals are never held.) */
export const MAX_HELD_BORROW_DAYS = 3;
/** Stripe's card fee: this share of each charge plus a fixed amount (Stripe Canada's standard domestic rate: 2.9% + $0.30). */
export const STRIPE_FEE_PERCENT = 0.029;
export const STRIPE_FEE_FIXED = 0.3;
/** The processing fee is Stripe's cost times this (a 25% markup), rounded up to the next ROUND_UP_TO. */
export const DEPOSIT_FEE_MARKUP = 1.25;
export const DEPOSIT_FEE_ROUND_UP_TO = 0.05;

export type DepositMode = "authorization" | "refundable_charge";

/** THE day count (borrow, rental, ShareCoins, hold vs charge): return date minus start date, at least 1. Dec 12 to Dec 15 is 3 days. With no start date it counts from `now`. */
export function borrowDays(startDate: Date | string | null | undefined, endDate: Date | string | null | undefined, now: Date = new Date()): number {
  if (!endDate) return 1;
  const start = startDate ? new Date(startDate).getTime() : now.getTime();
  const days = Math.ceil((new Date(endDate).getTime() - start) / (24 * 3_600_000));
  return Math.max(1, Number.isFinite(days) ? days : 1);
}

/** How a borrow's deposit is taken: held for 1 to MAX_HELD_BORROW_DAYS days, charged (refundably) beyond that. With holds off, always charged. */
export function borrowDepositMode(days: number): DepositMode {
  return holdsEnabled() && days <= MAX_HELD_BORROW_DAYS ? "authorization" : "refundable_charge";
}

/** How a rental's deposit is taken: always a refundable charge, whatever the length (one payment of rental + deposit + fee). */
export function rentalDepositMode(): DepositMode {
  return "refundable_charge";
}

/**
 * THE processing fee (borrows and rentals share it), in dollars, on a payment of `totalCharged` dollars. Stripe keeps its fee on a charge
 * even when it is refunded, so the fee must cover Stripe's fee on the whole payment (the fee included), plus the markup:
 *   cost = (percent x total + fixed) / (1 - percent),  fee = cost x markup, rounded up to the next 5 cents.
 * `totalCharged` is the deposit for a refundable-charge borrow (deposit + fee is one payment) and rental + deposit for a rental. The
 * web and mobile apps mirror this from the published constants (pricing-bands.ts), so the checkout shows what the server will charge.
 */
export function processingFeeFor(totalCharged: number): number {
  if (!(totalCharged > 0)) return 0;
  const cost = (STRIPE_FEE_PERCENT * totalCharged + STRIPE_FEE_FIXED) / (1 - STRIPE_FEE_PERCENT);
  const steps = Math.ceil((cost * DEPOSIT_FEE_MARKUP) / DEPOSIT_FEE_ROUND_UP_TO - 1e-9);
  return Math.round(steps * DEPOSIT_FEE_ROUND_UP_TO * 100) / 100;
}

/** The processing fee on a borrow's deposit: a hold has none (a released authorization costs Stripe nothing); a charge pays processingFeeFor(deposit). */
export function depositProcessingFee(deposit: number, mode: DepositMode): number {
  return mode === "refundable_charge" ? processingFeeFor(deposit) : 0;
}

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
    // The borrow deposit's hold-or-charge rule and the processing fee's rates (one fee for borrows and rentals), so the apps can show what the server will charge.
    borrowDeposit: {
      maxHeldDays: holdsEnabled() ? MAX_HELD_BORROW_DAYS : 0, // 0: nothing is held, every borrow is charged (HOLDS_ENABLED)
      stripePercent: STRIPE_FEE_PERCENT,
      stripeFixed: STRIPE_FEE_FIXED,
      markup: DEPOSIT_FEE_MARKUP,
      roundUpTo: DEPOSIT_FEE_ROUND_UP_TO,
    },
  };
}
