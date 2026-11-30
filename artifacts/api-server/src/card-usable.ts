// The one question "is the member's saved card usable?": a card is on file and it is not past its expiry month. A card works through the
// last day of the month printed on it, so it is unusable from the first instant of the next month (UTC). A card with no expiry stored
// (an older record) counts as usable: nothing says otherwise. Used by the badge, the borrow and rent gate, the nudges and the sweep.

export interface StoredCardFacts {
  stripePaymentMethodId?: string | null;
  expMonth?: number | null;
  expYear?: number | null;
}

/** The first instant the card is no longer usable, or null when no expiry is stored. */
export function cardExpiresAt(expMonth?: number | null, expYear?: number | null): Date | null {
  const month = Number(expMonth);
  const year = Number(expYear);
  if (!Number.isInteger(month) || !Number.isInteger(year) || month < 1 || month > 12 || year < 2000) return null;
  return new Date(Date.UTC(year, month, 1)); // month is 1-based here, so this is the 1st of the following month
}

export function cardIsUsable(card: StoredCardFacts, now: Date = new Date()): boolean {
  if (!card.stripePaymentMethodId) return false;
  const end = cardExpiresAt(card.expMonth, card.expYear);
  return end === null || now.getTime() < end.getTime();
}

/** A card is on file but its expiry month has passed. */
export function cardIsExpired(card: StoredCardFacts, now: Date = new Date()): boolean {
  return !!card.stripePaymentMethodId && !cardIsUsable(card, now);
}
