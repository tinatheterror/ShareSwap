const PRIVATE_SCREEN = /^\/(?:wallet|sharecoin-wallet|my-shared-items|transactions|achievements|score-history|referrals|settings|edit-profile|payment-methods|subscription|verification|notifications|verify-email-prompt)$/;

export function requiresSignIn(pathname: string): boolean {
  return PRIVATE_SCREEN.test(pathname) || /^\/(?:chat|edit-item)\/\d+$/.test(pathname);
}

/** Resume read-only screens, never replay a mutation or accept arbitrary URLs. */
export function resumeDestination(
  returnTo: unknown,
  returnUserId: unknown,
  userId: number,
): string {
  if (typeof returnTo !== "string" || String(userId) !== returnUserId) return "/(tabs)";
  if (/^\/chat\/\d+(?:\?requestId=\d+)?$/.test(returnTo)) return returnTo;
  if (PRIVATE_SCREEN.test(returnTo)) return returnTo;
  if (/^\/(?:item|profile|edit-item)\/\d+$/.test(returnTo)) return returnTo;
  if (/^\/(?:inbox|profile|share|wishlist|games)?$/.test(returnTo)) return returnTo;
  return "/(tabs)";
}
type AuthRouter = { dismissTo: (href: never) => void; push: (href: never) => void };

/**
 * Leaves the sign-in and sign-up sheets for good once someone is signed in (email, Apple, Google, or a login that finds the account has
 * no location yet). The sheets are modals stacked over the tabs, so `replace` would swap the top sheet for the destination and leave
 * it INSIDE a modal: home as a card over whatever the root puts on screen (the location step), which has to be swiped away. This
 * pops the sheets off so the tabs are the real root screen, and only then opens a deeper destination (a chat, an item) on top.
 */
export function leaveAuthSheets(router: AuthRouter, destination: string = "/(tabs)") {
  router.dismissTo("/(tabs)" as never);
  if (destination !== "/(tabs)") router.push(destination as never);
}
