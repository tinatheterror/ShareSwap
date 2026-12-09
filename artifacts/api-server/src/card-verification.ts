/**
 * A deposit hold that fails because the card's bank wants the cardholder to authenticate (3D Secure). The borrow hold is confirmed
 * off-session with the saved card, so the bank's challenge cannot be shown; the borrower is told to use a different card. (On-session 3D
 * Secure for deposit holds is a later item: docs/post-launch-plans.md.)
 */
export const CARD_VERIFICATION_REQUIRED_CODE = "CARD_VERIFICATION_REQUIRED";
export const CARD_VERIFICATION_MESSAGE = "Your bank needs extra verification for this card. Try a different card.";

export function isCardVerificationRequired(error: unknown): boolean {
  const e = error as any;
  if (!e || typeof e !== "object") return false;
  const codes = [e.code, e.decline_code, e.raw?.code, e.raw?.decline_code, e.payment_intent?.last_payment_error?.code, e.raw?.payment_intent?.last_payment_error?.code];
  if (codes.includes("authentication_required")) return true;
  return e.payment_intent?.status === "requires_action" || e.raw?.payment_intent?.status === "requires_action";
}
