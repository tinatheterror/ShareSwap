/** What Stripe says about the user's Connect account, as GET /api/stripe/connect/status returns it. */
export interface ConnectStatusFacts {
  connected: boolean;
  detailsSubmitted: boolean;
  payoutsEnabled: boolean;
  /** Stripe needs information from the user (currently due or past due). */
  requirementsDue?: boolean;
  /** Stripe has something in review (requirements.pending_verification). */
  pendingVerification?: boolean;
}

export type PayoutAccountState = "not_connected" | "active" | "needs_info" | "in_progress" | "none";

/**
 * Which payout-account banner to show. Something due always wins ("Stripe needs more information" with "Finish
 * verification"); "Almost done" only when Stripe has something in review and nothing is due. Payouts off with
 * neither shows no banner.
 */
export function payoutAccountState(s: ConnectStatusFacts): PayoutAccountState {
  if (!s.connected || !s.detailsSubmitted) return "not_connected";
  if (s.payoutsEnabled) return "active";
  if (s.requirementsDue) return "needs_info";
  if (s.pendingVerification) return "in_progress";
  return "none";
}

/** The banner shown while Stripe has something in review and nothing is due. */
export const IN_PROGRESS_BANNER = {
  title: "Almost done",
  body: "Stripe is reviewing your details. Payouts turn on automatically, usually within a few minutes.",
} as const;
