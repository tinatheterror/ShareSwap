import { TAB_COUNT, TAB_TARGETS, tabBarRect, tabIndexFor, tabRouteFor, tabSpotlightRect } from "../tabSpotlight";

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
  expect(bar.x).toBe(16);
  expect(bar.width).toBe(358);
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
