import type { TourTarget } from "@workspace/onboarding-content";

// Where the first-run tour points on the bottom tab bar. The tab bar is drawn by the system (native tabs on iOS 26, the classic bar
// elsewhere), so the app cannot measure it; the five tabs are equal slots, and the bar's frame is worked out from the screen and the
// safe area. These numbers are what the tour trusts: adjust them here if a device shows the ring off its tab.

export type TabRoute = "/(tabs)" | "/(tabs)/share" | "/(tabs)/inbox" | "/(tabs)/wishlist" | "/(tabs)/profile";

/** The tour targets that are a bottom tab, in the bar's order, with the screen each opens. */
export const TAB_TARGETS: { target: TourTarget; route: TabRoute }[] = [
  { target: "browse", route: "/(tabs)" },
  { target: "list", route: "/(tabs)/share" },
  { target: "inbox", route: "/(tabs)/inbox" },
  { target: "wishlist", route: "/(tabs)/wishlist" },
  { target: "profile", route: "/(tabs)/profile" },
];

/** How far (points) the Home ring moves right to sit on its icon. */
export const HOME_NUDGE = 8;

export const TAB_COUNT = TAB_TARGETS.length;

export function tabIndexFor(target: TourTarget): number {
  return TAB_TARGETS.findIndex((tab) => tab.target === target);
}

export function tabRouteFor(target: TourTarget): TabRoute | null {
  // The ShareCoin balance is on the Home screen, so the wallet step opens Home.
  if (target === "wallet") return "/(tabs)";
  return TAB_TARGETS.find((tab) => tab.target === target)?.route ?? null;
}

export type Rect = { x: number; y: number; width: number; height: number };

export type BarKind = "classic" | "floating" | "web";

/** The tab bar as a rectangle on the screen. `floating` is the iOS 26 glass bar: a pill inset from the edges and floating above the home indicator. */
export function tabBarRect(args: { screenWidth: number; screenHeight: number; bottomInset: number; kind: BarKind; android?: boolean }): Rect {
  const { screenWidth, screenHeight, bottomInset, kind, android } = args;
  if (kind === "floating") {
    const height = 62;
    const margin = 16;
    const bottomGap = Math.max(bottomInset - 10, 8);
    return { x: margin, y: screenHeight - bottomGap - height, width: screenWidth - margin * 2, height };
  }
  const height = kind === "web" ? 84 : (android ? 56 : 49) + bottomInset;
  return { x: 0, y: screenHeight - height, width: screenWidth, height };
}

/** The ring around one tab: its slot of the bar, with a little room around it. */
export function tabSpotlightRect(index: number, bar: Rect): Rect | null {
  if (!Number.isInteger(index) || index < 0 || index >= TAB_COUNT) return null;
  const slot = bar.width / TAB_COUNT;
  const pad = 4;
  // The first tab's icon sits a little right of the middle of its slot, so its ring is moved over to centre on the icon.
  const nudge = index === 0 ? HOME_NUDGE : 0;
  return { x: bar.x + slot * index + pad + nudge, y: bar.y + pad, width: slot - pad * 2, height: bar.height - pad * 2 };
}
