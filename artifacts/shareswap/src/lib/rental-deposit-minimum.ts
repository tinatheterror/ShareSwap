import type { PricingBands } from "@/lib/pricing-bands";

/** A rental deposit can't be lower than a borrow's minimum, even when the item is worth less. The number comes from the server's pricing bands. */
export const RENTAL_DEPOSIT_MINIMUM_FALLBACK = 5;

export function rentalDepositMinimum(bands: Pick<PricingBands, "floors"> | null | undefined): number {
  return bands?.floors?.borrowDeposit ?? RENTAL_DEPOSIT_MINIMUM_FALLBACK;
}

export const rentalDepositMinimumMessage = (minimum: number) => `Minimum deposit is $${minimum}`;

/** True when the owner has typed a deposit (including 0) below the minimum. A deposit not typed yet (the suggestion) is never "below". */
export function depositBelowMinimum(typed: number | null | undefined, minimum: number): boolean {
  return typed !== null && typed !== undefined && Number.isFinite(typed) && typed < minimum;
}

/** What is sent to the server: never more than the item is worth, but never below the minimum either (the minimum wins). */
export function rentalDepositToSend(deposit: number, maxCharge: number, minimum: number): number {
  return Math.max(minimum, Math.min(deposit, maxCharge));
}

/**
 * A new estimate came back. The deposit the owner typed stays; it changes only when it is no longer allowed: more than the item is now
 * worth (it drops to that). With no typed deposit there is nothing to keep, and the new suggestion shows. A typed amount under the
 * minimum is left as typed: the form already says "Minimum deposit is $5" and will not save it.
 */
export function depositKeptForNewValue(typed: number | null, maxCharge: number, minimum: number): { deposit: number | null; lowered: boolean } {
  if (typed === null || !Number.isFinite(typed)) return { deposit: null, lowered: false };
  if (typed < minimum) return { deposit: typed, lowered: false };
  const allowed = rentalDepositToSend(typed, maxCharge, minimum);
  return { deposit: allowed, lowered: allowed < typed };
}

export const depositLoweredMessage = (kept: number, maxCharge: number) =>
  `We lowered your deposit to $${kept}: the item is now valued at $${maxCharge}, and a deposit can't be more than that.`;
