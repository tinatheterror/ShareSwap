/** What Stripe still needs from a Connect account, from its `requirements` block. */
export function connectRequirementsDue(account: { requirements?: { currently_due?: string[] | null; past_due?: string[] | null } | null }): boolean {
  const req = account.requirements;
  return (req?.currently_due?.length ?? 0) > 0 || (req?.past_due?.length ?? 0) > 0;
}

/** True when Stripe has something in review (requirements.pending_verification). */
export function connectPendingVerification(account: { requirements?: { pending_verification?: string[] | null } | null }): boolean {
  return (account.requirements?.pending_verification?.length ?? 0) > 0;
}
