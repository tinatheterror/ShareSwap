// Where to get the mobile app, and the words about referrals that the web shows. The store addresses are placeholders until the app
// is live: the Play address is built from the app's package name, and the App Store one needs the app's numeric id (the 0000000000 below).
// Set VITE_APP_STORE_URL / VITE_PLAY_STORE_URL to override either without a code change.

export const APP_STORE_URL: string = (import.meta.env.VITE_APP_STORE_URL as string | undefined) || "https://apps.apple.com/app/shareswap/id0000000000";
export const PLAY_STORE_URL: string = (import.meta.env.VITE_PLAY_STORE_URL as string | undefined) || "https://play.google.com/store/apps/details?id=com.shareswap.mobile";

/** The app's own address (app.json scheme). Opens the sign-up screen with the code filled in. */
export function openInAppUrl(code?: string | null): string {
  return code ? `shareswap://register?ref=${encodeURIComponent(code)}` : "shareswap://register";
}

/** The Referrals page. */
export const REFERRAL_REWARD_COPY = "You get 10 ShareCoins and your friend gets 5 when they join with your link and get verified.";

/** What a member sends a friend. It speaks to the friend, so it says "we'll both", not "you get". */
export function referralShareText(code: string): string {
  return `Join me on ShareSwap! Use my code ${code} when you sign up. We'll both get ShareCoins once you're verified.`;
}

/** The link a member shares: the invite page, not the web sign-up. */
export function referralShareUrl(origin: string, code: string): string {
  return `${origin}/register?ref=${encodeURIComponent(code)}`;
}
