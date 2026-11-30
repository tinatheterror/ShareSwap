/**
 * Leave a screen the way a back button should. Going back needs somewhere to go back to: opened straight from a link, or after a page
 * reload, there is no screen before this one and a plain back does nothing. Then the given fallback is where the person lands.
 */
export interface LeaveRouter {
  back: () => void;
  replace: (href: never) => void;
  canGoBack?: () => boolean;
}

export function leaveScreen(router: LeaveRouter, fallback = "/(tabs)"): void {
  if (router.canGoBack?.() ?? true) router.back();
  else router.replace(fallback as never);
}
