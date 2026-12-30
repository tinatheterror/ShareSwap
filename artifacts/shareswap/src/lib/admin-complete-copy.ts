/** What the admin "Complete" button will do with the money, in words, shown before the admin confirms. The processing fee and any rental stay, as in a normal return. */
export function completeRefundLine(tx: { depositMethod?: string | null; depositMode?: string | null; depositPaymentIntentId?: string | null; trustDepositAmount?: string | null }): string {
  if (tx.depositMethod === "in_person") return "Nothing will be refunded: the deposit was paid in person, so the owner gives it back.";
  if (!tx.depositPaymentIntentId) return "Nothing will be refunded: no deposit was paid in the app.";
  if (tx.depositMode === "authorization") return "The temporary deposit hold will be released. The borrower is not charged.";
  const amount = tx.trustDepositAmount ? `the $${parseFloat(tx.trustDepositAmount).toFixed(2)} deposit` : "the deposit";
  return `Will refund ${amount} to the borrower's card. The processing fee (and any rental fee) is kept.`;
}
