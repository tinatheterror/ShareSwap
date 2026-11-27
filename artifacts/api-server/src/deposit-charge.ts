/**
 * What a refundable-charge PaymentIntent gives back to the borrower, in cents: the deposit only.
 *
 * A borrow's refundable charge is one payment of deposit + processing fee. The deposit is refunded after a safe return (or what is left of it
 * after a claim) and the fee stays, so every release of that charge refunds this amount, not the whole payment. The deposit is recorded on the
 * PaymentIntent itself (metadata.depositAmount, in dollars) when it is created. A charge made without a fee (a waived borrower, a rental, a
 * charge from before the fee) is all deposit, so the whole amount comes back, as before.
 */
export function refundableDepositCents(intent: { amount?: number | null; amount_received?: number | null; metadata?: Record<string, string> | null }): number {
  const charged = Number(intent.amount_received || intent.amount || 0);
  const deposit = Math.round(Number(intent.metadata?.depositAmount) * 100);
  return Number.isFinite(deposit) && deposit > 0 ? Math.min(charged, deposit) : charged;
}

/**
 * The amount to name when refunding a refundable charge's whole deposit, or undefined to refund the whole payment. It is named only when
 * the payment is bigger than the deposit (a fee is in it), so a charge with no fee is refunded exactly as it always was.
 */
export function depositRefundAmount(intent: { amount?: number | null; amount_received?: number | null; metadata?: Record<string, string> | null }): number | undefined {
  const charged = Number(intent.amount_received || intent.amount || 0);
  const deposit = refundableDepositCents(intent);
  return charged > 0 && deposit > 0 && deposit < charged ? deposit : undefined;
}

/**
 * What a refundable-charge PaymentIntent that also carries a RENTAL gives back to a requester who cancels, in cents, and how much of that
 * is the rental: the deposit plus the rental, never the processing fee. A rental whose deposit is charged is ONE payment of
 * deposit + rental + processing fee (like a borrow's deposit + fee), recorded on the intent as metadata.rentalAmountCharged. A payment without
 * that key (a borrow, or a rental charged before this change, whose rental was its own payment) has no rental in it.
 * `amount` is undefined when the whole payment is the answer (nothing to keep).
 */
export function cancelRefundOfRefundableCharge(intent: { amount?: number | null; amount_received?: number | null; metadata?: Record<string, string> | null }): { amount: number | undefined; rentalCents: number } {
  const charged = Number(intent.amount_received || intent.amount || 0);
  const deposit = refundableDepositCents(intent);
  const rentalMeta = Math.round(Number(intent.metadata?.rentalAmountCharged) * 100);
  const rentalCents = Number.isFinite(rentalMeta) && rentalMeta > 0 ? rentalMeta : 0;
  const keep = Math.min(charged, deposit + rentalCents);
  return { amount: charged > 0 && keep > 0 && keep < charged ? keep : undefined, rentalCents: charged > 0 && deposit + rentalCents <= charged ? rentalCents : 0 };
}
