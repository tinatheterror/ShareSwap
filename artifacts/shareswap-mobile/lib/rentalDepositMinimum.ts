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

/** Said when a new estimate leaves the deposit the owner typed higher than the item is now worth, so it is shown (and sent) lowered. */
export const depositLoweredMessage = (kept: number, maxCharge: number) =>
  `We lowered your deposit to $${kept}: the item is now valued at $${maxCharge}, and a deposit can't be more than that.`;
