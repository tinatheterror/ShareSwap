// The words about referrals. The same sentences as the web's lib/app-links.ts.

/** The Referrals screen. */
export const REFERRAL_REWARD_COPY = "You get 10 ShareCoins and your friend gets 5 when they join with your link and get verified.";

export const REFERRAL_NOT_FOUND_MESSAGE = "Referral code not found";

/** What a member sends a friend. It speaks to the friend, so it says "we'll both", not "you get". */
export function referralShareText(code: string): string {
  return `Join me on ShareSwap! Use my code ${code} when you sign up. We'll both get ShareCoins once you're verified.`;
}

/** The invite page the shared link opens (it sends people to the app, not the web sign-up). */
export function referralInviteLink(baseUrl: string, code: string): string {
  return `${baseUrl}/register?ref=${encodeURIComponent(code)}`;
}
