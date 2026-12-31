/** A rental deposit can't be lower than a borrow's minimum, even when the item is worth less. The number comes from the server's pricing bands. */
export const RENTAL_DEPOSIT_MINIMUM_FALLBACK = 5;

export function rentalDepositMinimum(bands: { floors?: { borrowDeposit?: number } } | null | undefined): number {
  return bands?.floors?.borrowDeposit ?? RENTAL_DEPOSIT_MINIMUM_FALLBACK;
}

export const rentalDepositMinimumMessage = (minimum: number) => `Minimum deposit is $${minimum}`;

/** True when the owner has typed a deposit (including 0) below the minimum. */
export function depositBelowMinimum(typed: number | null | undefined, minimum: number): boolean {
  return typed !== null && typed !== undefined && Number.isFinite(typed) && typed < minimum;
}
