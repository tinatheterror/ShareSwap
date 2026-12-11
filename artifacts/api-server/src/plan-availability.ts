import { PLATFORM_FEE_FREE_UNTIL, rentalPlatformFeeRate } from "./platform-fee.js";

/**
 * Whether the Pro plan can be bought. It is hidden for launch: the code, the Stripe product and its price stay, and members who already
 * have Pro keep it, but nobody can start a new Pro subscription. Flip this when Pro comes back (see docs/post-launch.md).
 */
export const PRO_PLAN_AVAILABLE = false;

export const PRO_UNAVAILABLE_MESSAGE = "The Pro plan is not available right now.";

/** The answer to give when a request asks to start Pro while it is hidden, or null when the request may go ahead. */
export function proPlanBlocked(tier: unknown, available: boolean = PRO_PLAN_AVAILABLE): { status: 400; body: { message: string } } | null {
  if (tier === "pro" && !available) return { status: 400, body: { message: PRO_UNAVAILABLE_MESSAGE } };
  return null;
}

/**
 * The line on the Free plan card about rental fees. It follows the real fee: while the fee is zero it names the month fees start, afterwards it
 * states the rate a Free member pays, so the card needs no edit on June 1, 2027.
 */
export function freePlanRentalFeeNote(now: Date = new Date()): string {
  const rate = rentalPlatformFeeRate("free", now);
  if (rate === 0) {
    const month = new Intl.DateTimeFormat("en-CA", { month: "long", year: "numeric", timeZone: "America/Vancouver" }).format(PLATFORM_FEE_FREE_UNTIL);
    return `No rental fees until ${month}`;
  }
  return `${Math.round(rate * 100)}% service fee on rentals`;
}
