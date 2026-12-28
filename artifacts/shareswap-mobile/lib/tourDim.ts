import type { Rect } from "@/lib/tabSpotlight";

/** The corner radius of the tour's ring, and of the opening cut in the dimming around it, so the two meet with no square corner showing. */
export const RING_RADIUS = 16;

/**
 * An SVG path (fill-rule evenodd) that covers the whole screen except a rounded rectangle: the dimming with the ring's opening cut out.
 * Four rectangles around the ring leave its rounded corners uncovered, which shows as square corners behind the border.
 */
export function dimPathWithHole(screenWidth: number, screenHeight: number, hole: Rect, radius = RING_RADIUS): string {
  const r = Math.max(0, Math.min(radius, hole.width / 2, hole.height / 2));
  const { x, y, width: w, height: h } = hole;
  const f = (n: number) => Number(n.toFixed(2));
  return [
    `M0 0H${f(screenWidth)}V${f(screenHeight)}H0Z`,
    `M${f(x + r)} ${f(y)}H${f(x + w - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w)} ${f(y + r)}V${f(y + h - r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + w - r)} ${f(y + h)}H${f(x + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x)} ${f(y + h - r)}V${f(y + r)}A${f(r)} ${f(r)} 0 0 1 ${f(x + r)} ${f(y)}Z`,
  ].join("");
}
