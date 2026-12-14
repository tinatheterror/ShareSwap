/** What Stripe still needs from a Connect account, from its `requirements` block. */
export function connectRequirementsDue(account: { requirements?: { currently_due?: string[] | null; past_due?: string[] | null } | null }): boolean {
  const req = account.requirements;
  return (req?.currently_due?.length ?? 0) > 0 || (req?.past_due?.length ?? 0) > 0;
}
