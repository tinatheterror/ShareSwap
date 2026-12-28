import { GLASS_TRACK_INSET, TAB_COUNT, TAB_TARGETS, tabBarRect, tabIndexFor, tabRouteFor, tabSpotlightRect, type BarKind } from "../tabSpotlight";

test("the five tour targets are the five bottom tabs, in the bar's order", () => {
  expect(TAB_COUNT).toBe(5);
  expect(TAB_TARGETS.map((t) => t.route)).toEqual(["/(tabs)", "/(tabs)/share", "/(tabs)/inbox", "/(tabs)/wishlist", "/(tabs)/profile"]);
  expect(["browse", "list", "inbox", "wishlist", "profile"].map((t) => tabIndexFor(t as never))).toEqual([0, 1, 2, 3, 4]);
});

test("a step with no tab to point at has no tab ring, and opens no screen except the wallet step, which opens Home", () => {
  for (const target of ["none", "wallet", "sharedItems"] as const) {
    expect(tabIndexFor(target)).toBe(-1);
    expect(tabRouteFor(target)).toBe(target === "wallet" ? "/(tabs)" : null);
    expect(tabSpotlightRect(tabIndexFor(target), { x: 0, y: 0, width: 400, height: 80 })).toBeNull();
  }
});

test("the classic bar is as wide as the screen and as tall as the bar plus the home indicator", () => {
  expect(tabBarRect({ screenWidth: 390, screenHeight: 844, bottomInset: 34, kind: "classic" })).toEqual({ x: 0, y: 844 - 83, width: 390, height: 83 });
  expect(tabBarRect({ screenWidth: 360, screenHeight: 800, bottomInset: 0, kind: "classic", android: true })).toEqual({ x: 0, y: 744, width: 360, height: 56 });
  expect(tabBarRect({ screenWidth: 400, screenHeight: 700, bottomInset: 0, kind: "web" }).height).toBe(84);
});

test("the glass bar floats inset from the edges, above the home indicator", () => {
  const bar = tabBarRect({ screenWidth: 390, screenHeight: 844, bottomInset: 34, kind: "floating" });
  expect(bar.x).toBe(GLASS_TRACK_INSET);
  expect(bar.width).toBe(390 - GLASS_TRACK_INSET * 2);
  expect(bar.y + bar.height).toBeLessThan(844);
  expect(bar.y + bar.height).toBeGreaterThan(844 - 34);
});

test("each tab's ring is its own fifth of the bar, inside it, and the five do not overlap", () => {
  const bar = tabBarRect({ screenWidth: 390, screenHeight: 844, bottomInset: 34, kind: "classic" });
  const rings = [0, 1, 2, 3, 4].map((i) => tabSpotlightRect(i, bar)!);
  rings.forEach((ring, i) => {
    expect(ring.x).toBeGreaterThanOrEqual(bar.x);
    expect(ring.x + ring.width).toBeLessThanOrEqual(bar.x + bar.width);
    expect(ring.y).toBeGreaterThanOrEqual(bar.y);
    expect(ring.y + ring.height).toBeLessThanOrEqual(bar.y + bar.height);
    if (i > 0) expect(ring.x).toBeGreaterThanOrEqual(rings[i - 1].x + rings[i - 1].width);
  });
  expect(rings[2].x + rings[2].width / 2).toBeCloseTo(bar.x + bar.width / 2, 5);
  expect(tabSpotlightRect(5, bar)).toBeNull();
  expect(tabSpotlightRect(-1, bar)).toBeNull();
});

// Home and Share sat too far left and Wishlist and Profile too far right of their icons: the old ring had a fixed nudge for Home alone and
// slots as wide as the pill's fifths. The ring is now the bar's centre plus (i - 2) slots, the same rule for every tab, on every size.
describe("every ring follows one rule from the bar's centre, on small and large phones", () => {
  const screens: { name: string; width: number; height: number; inset: number; kind: BarKind; android?: boolean }[] = [
    { name: "iPhone SE", width: 375, height: 667, inset: 0, kind: "classic" },
    { name: "iPhone 15", width: 393, height: 852, inset: 34, kind: "classic" },
    { name: "iPhone 15 Pro Max", width: 430, height: 932, inset: 34, kind: "classic" },
    { name: "iPhone 16 glass bar", width: 393, height: 852, inset: 34, kind: "floating" },
    { name: "iPhone 17 Pro Max glass bar", width: 440, height: 956, inset: 34, kind: "floating" },
    { name: "iPhone SE glass bar", width: 375, height: 667, inset: 0, kind: "floating" },
    { name: "Android", width: 412, height: 915, inset: 24, kind: "classic", android: true },
    { name: "small Android", width: 360, height: 640, inset: 0, kind: "classic", android: true },
  ];
  test.each(screens)("$name: centred on the screen, mirrored left to right, evenly spaced, no per-tab offset", ({ width, height, inset, kind, android }) => {
    const bar = tabBarRect({ screenWidth: width, screenHeight: height, bottomInset: inset, kind, android });
    const rings = [0, 1, 2, 3, 4].map((i) => tabSpotlightRect(i, bar)!);
    const centre = (r: { x: number; width: number }) => r.x + r.width / 2;
    const pitch = centre(rings[1]) - centre(rings[0]);
    expect(centre(rings[2])).toBeCloseTo(width / 2, 5); // Inbox is the middle of the screen
    rings.forEach((ring, i) => {
      expect(centre(ring)).toBeCloseTo(width / 2 + (i - 2) * pitch, 5); // the same rule for every tab, Home included
      expect(centre(ring) + centre(rings[4 - i])).toBeCloseTo(width, 5); // Home mirrors Profile, Share mirrors Wishlist
      expect(ring.width).toBeCloseTo(rings[0].width, 5);
    });
  });
  test("the glass bar's tabs are closer together than the pill's fifths, so its outer rings sit further in than the classic bar's", () => {
    const glass = tabBarRect({ screenWidth: 393, screenHeight: 852, bottomInset: 34, kind: "floating" });
    const classic = tabBarRect({ screenWidth: 393, screenHeight: 852, bottomInset: 34, kind: "classic" });
    expect(tabSpotlightRect(0, glass)!.x).toBeGreaterThan(tabSpotlightRect(0, classic)!.x);
    expect(tabSpotlightRect(4, glass)!.x).toBeLessThan(tabSpotlightRect(4, classic)!.x);
  });
});
