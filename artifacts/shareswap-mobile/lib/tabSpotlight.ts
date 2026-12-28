import type { TourTarget } from "@workspace/onboarding-content";

// Where the first-run tour points on the bottom tab bar. The tab bar is drawn by the system (native tabs on iOS 26, the classic bar
// elsewhere), so the app cannot measure it. What is known: the five tabs are equal slots of a bar that is centred on the screen, so
// the ring of tab i sits at the bar's centre plus (i - 2) slot widths, the same for every tab. There is no per-tab offset: a ring that
// is off is off because the bar's frame below is wrong, and the frame is the one number to fix.
//
//   classic bar (Android, iPhone before iOS 26, web): full screen width, so the slots are exact.
//   glass bar (iOS 26 native tabs): a pill floating above the home indicator. Its items sit inside the pill's own padding, so the
//   slots are narrower than the pill's fifths. GLASS_TRACK_INSET is the distance from the screen edge to where the items begin.
//   It is an estimate; check it on a small and a large iPhone (see tabSpotlight.test.ts for what it must satisfy).

export type TabRoute = "/(tabs)" | "/(tabs)/share" | "/(tabs)/inbox" | "/(tabs)/wishlist" | "/(tabs)/profile";

/** The tour targets that are a bottom tab, in the bar's order, with the screen each opens. */
export const TAB_TARGETS: { target: TourTarget; route: TabRoute }[] = [
  { target: "browse", route: "/(tabs)" },
  { target: "list", route: "/(tabs)/share" },
  { target: "inbox", route: "/(tabs)/inbox" },
  { target: "wishlist", route: "/(tabs)/wishlist" },
  { target: "profile", route: "/(tabs)/profile" },
];

/** The glass bar: distance (points) from each screen edge to the start of the first tab's slot (the pill's margin plus its inner padding). */
export const GLASS_TRACK_INSET = 28;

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

/** The tab bar as a rectangle on the screen: the strip the five equal tab slots divide. `floating` is the iOS 26 glass bar: a pill inset from the edges and floating above the home indicator. */
export function tabBarRect(args: { screenWidth: number; screenHeight: number; bottomInset: number; kind: BarKind; android?: boolean }): Rect {
  const { screenWidth, screenHeight, bottomInset, kind, android } = args;
  if (kind === "floating") {
    const height = 62;
    const margin = GLASS_TRACK_INSET;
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
  return { x: bar.x + slot * index + pad, y: bar.y + pad, width: slot - pad * 2, height: bar.height - pad * 2 };
}
