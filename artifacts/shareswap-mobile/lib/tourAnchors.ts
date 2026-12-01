import type { Rect } from "@/lib/tabSpotlight";

// Where something that is not a bottom tab sits on screen, for the first-run tour's ring. The screen that draws the thing measures it
// (measureInWindow) and reports it here; the tour reads it. Nothing reported means no ring, and the tour shows a centred card instead.

export type AnchorName = "wallet";

const rects = new Map<AnchorName, Rect>();
const listeners = new Set<() => void>();

export function reportAnchor(name: AnchorName, rect: Rect | null): void {
  const old = rects.get(name);
  if (!rect) {
    if (old) rects.delete(name);
    else return;
  } else if (old && old.x === rect.x && old.y === rect.y && old.width === rect.width && old.height === rect.height) {
    return;
  } else {
    rects.set(name, rect);
  }
  listeners.forEach((fn) => fn());
}

export function getAnchor(name: AnchorName): Rect | null {
  return rects.get(name) ?? null;
}

export function subscribeAnchors(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The ring around an anchor: its rectangle with a little room around it. */
export function padRect(rect: Rect, pad = 4): Rect {
  return { x: rect.x - pad, y: rect.y - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 };
}
