/** Wording for paid rental extensions (borrow extensions are free). The server prices them (GET /api/requests/:id/extension-quote). */
export interface ExtensionQuote {
  days: number;
  rentalAmount: number;
  processingFee: number;
  total: number;
}

export const extensionMoney = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** "2 extra days: $20 + $1.15 fee. You'll only be charged if the owner accepts." */
export function extensionPriceLine(q: Pick<ExtensionQuote, "days" | "rentalAmount" | "processingFee">): string {
  return `${q.days} extra day${q.days === 1 ? "" : "s"}: ${extensionMoney(q.rentalAmount)} + $${Number(q.processingFee).toFixed(2)} fee. You'll only be charged if the owner accepts.`;
}

/** The owner's button: "Accept ($20)" for a paid extension, "Accept" for a free one. */
export function extensionAcceptLabel(amount: number | string | null | undefined): string {
  const n = Number(amount);
  return Number.isFinite(n) && n > 0 ? `Accept (${extensionMoney(n)})` : "Accept";
}

/** The chat stamp for a request: "⏳ Tina L. requested +1 day · New return date: Dec 25" (plain, like the other chat stamps). */
export function extensionRequestedStampText(actor: string, days: number | undefined, newReturnDate: string | null): string {
  return `⏳ ${actor} requested${days ? ` +${days} day${days === 1 ? "" : "s"}` : " more time"}${newReturnDate ? ` · New return date: ${newReturnDate}` : ""}`;
}
