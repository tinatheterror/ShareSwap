/**
 * Which payment button an accepted request shows its requester in the chat.
 * - "rental": a rental pays once for the rental, the processing fee and the security deposit ("Pay & confirm rental").
 * - "trust-deposit": a borrow with an in-app deposit pays its trust deposit ("Pay deposit").
 * - null: no payment step (in-person borrow deposit, swap, gift).
 * A rental never gets the trust deposit button: that opens the borrow deposit sheet, with a borrow's amount.
 */
export type AcceptedPayButton = "rental" | "trust-deposit" | null;

export function acceptedPayButton(request: { requestType: string; depositMethod?: string | null }): AcceptedPayButton {
  if (request.requestType === "RENT") return "rental";
  if (request.requestType === "BORROW" && request.depositMethod !== "in_person") return "trust-deposit";
  return null;
}
