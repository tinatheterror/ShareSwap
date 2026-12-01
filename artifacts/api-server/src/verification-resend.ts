// Sending the verification email again is limited to once a minute. The moment of the last send is not stored on its own: a token lives
// for 24 hours from the send, so the send was exactly one lifetime before the token expires.

export const VERIFICATION_RESEND_COOLDOWN_SECONDS = 60;
export const VERIFICATION_TOKEN_LIFETIME_MS = 24 * 60 * 60 * 1000;

/** Whole seconds left before another email may be sent; 0 when one may be sent now. */
export function resendCooldownRemaining(tokenExpiresAt: Date | null | undefined, now: number = Date.now()): number {
  if (!tokenExpiresAt) return 0;
  const sentAt = tokenExpiresAt.getTime() - VERIFICATION_TOKEN_LIFETIME_MS;
  const remainingMs = sentAt + VERIFICATION_RESEND_COOLDOWN_SECONDS * 1000 - now;
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}
