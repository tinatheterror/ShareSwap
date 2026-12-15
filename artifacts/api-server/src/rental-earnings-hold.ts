/**
 * Rental earnings reach the owner's available balance at handoff or EARNINGS_HOLD_DAYS after the renter's charge, whichever is
 * later. Stripe holds a card charge for a few business days before it is in the platform's available balance, and a withdrawal
 * is a transfer out of that balance, so the wait keeps owners from cashing out money Stripe has not cleared yet.
 *
 * The held payout row is created right after the renter's charge succeeds, so its created_at is the charge time.
 */
export const EARNINGS_HOLD_DAYS = 3;
export const EARNINGS_HOLD_MS = EARNINGS_HOLD_DAYS * 24 * 60 * 60 * 1000;

/** The earliest the earnings can be released, whatever else happens: the charge plus the hold. */
export function earningsNotBefore(chargedAt: Date): Date {
  return new Date(chargedAt.getTime() + EARNINGS_HOLD_MS);
}

/** True once the hold has passed (handoff is checked separately). */
export function earningsHoldPassed(chargedAt: Date, now: Date): boolean {
  return earningsNotBefore(chargedAt).getTime() <= now.getTime();
}

/**
 * When the earnings become available: the later of the handoff and the end of the hold. Null while the handoff has not happened,
 * because then the date is not known yet (`notBefore` is the earliest it can be).
 */
export function earningsAvailableAt(chargedAt: Date, handoffConfirmedAt: Date | null): Date | null {
  if (!handoffConfirmedAt) return null;
  const notBefore = earningsNotBefore(chargedAt);
  return handoffConfirmedAt.getTime() > notBefore.getTime() ? handoffConfirmedAt : notBefore;
}
