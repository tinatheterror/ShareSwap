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
