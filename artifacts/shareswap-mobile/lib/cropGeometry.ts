/**
 * Pure geometry for the photo editor. Everything is in "stage" coordinates (points inside the
 * editing viewport) except `toCropPixels`, which converts back to photo pixels.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Size {
  w: number;
  h: number;
}
export interface Pt {
  x: number;
  y: number;
}
export type Corner = "tl" | "tr" | "bl" | "br";

export const MIN_FRAME = 64;
export const MAX_ZOOM = 6;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** Scale that fits the whole photo inside the viewport at zoom 1. */
export function baseScale(view: Size, img: Size) {
  return Math.min(view.w / img.w, view.h / img.h);
}

/** Where the photo is drawn: centred in the viewport, scaled by zoom, shifted by pan. */
export function imageRect(view: Size, img: Size, zoom: number, pan: Pt): Rect {
  const s = baseScale(view, img) * zoom;
  const w = img.w * s;
  const h = img.h * s;
  return { x: view.w / 2 + pan.x - w / 2, y: view.h / 2 + pan.y - h / 2, w, h };
}

/** The part of the photo that is visible: photo rect clipped to the viewport. The crop frame lives here. */
export function visibleBounds(view: Size, photo: Rect): Rect {
  const x = Math.max(0, photo.x);
  const y = Math.max(0, photo.y);
  const r = Math.min(view.w, photo.x + photo.w);
  const b = Math.min(view.h, photo.y + photo.h);
  return { x, y, w: Math.max(0, r - x), h: Math.max(0, b - y) };
}

/** Largest frame of the given shape (null = whole area) that fits inside `bounds`, centred. */
export function fitFrame(bounds: Rect, ratio: number | null): Rect {
  if (!ratio) return { ...bounds };
  let w = bounds.w;
  let h = w / ratio;
  if (h > bounds.h) {
    h = bounds.h;
    w = h * ratio;
  }
  return { x: bounds.x + (bounds.w - w) / 2, y: bounds.y + (bounds.h - h) / 2, w, h };
}

/** Slide a frame so it stays inside bounds (size unchanged unless it is bigger than bounds). */
export function moveFrame(start: Rect, dx: number, dy: number, bounds: Rect): Rect {
  const w = Math.min(start.w, bounds.w);
  const h = Math.min(start.h, bounds.h);
  return {
    x: clamp(start.x + dx, bounds.x, bounds.x + bounds.w - w),
    y: clamp(start.y + dy, bounds.y, bounds.y + bounds.h - h),
    w,
    h,
  };
}

/**
 * Drag one corner of the frame; the opposite corner stays put. With a ratio the shape is kept,
 * otherwise the frame is free-form. The result never leaves bounds or shrinks below MIN_FRAME.
 */
export function resizeFrame(start: Rect, corner: Corner, dx: number, dy: number, ratio: number | null, bounds: Rect): Rect {
  const movesRight = corner === "tr" || corner === "br";
  const movesBottom = corner === "bl" || corner === "br";
  const ax = movesRight ? start.x : start.x + start.w; // fixed corner
  const ay = movesBottom ? start.y : start.y + start.h;
  const px = (movesRight ? start.x + start.w : start.x) + dx;
  const py = (movesBottom ? start.y + start.h : start.y) + dy;
  const sx = movesRight ? 1 : -1;
  const sy = movesBottom ? 1 : -1;
  const availW = movesRight ? bounds.x + bounds.w - ax : ax - bounds.x;
  const availH = movesBottom ? bounds.y + bounds.h - ay : ay - bounds.y;

  let w = Math.max(0, (px - ax) * sx);
  let h = Math.max(0, (py - ay) * sy);
  if (ratio) {
    w = Math.max(w, h * ratio);
    w = Math.min(w, availW, availH * ratio);
    w = Math.max(w, Math.min(MIN_FRAME, availW, availH * ratio));
    h = w / ratio;
  } else {
    w = Math.max(Math.min(w, availW), Math.min(MIN_FRAME, availW));
    h = Math.max(Math.min(h, availH), Math.min(MIN_FRAME, availH));
  }
  return { x: sx > 0 ? ax : ax - w, y: sy > 0 ? ay : ay - h, w, h };
}

/**
 * Keep the photo covering the crop frame: raise the zoom until the photo is at least as big as the
 * frame, cap it at MAX_ZOOM, and limit the pan so no frame edge hangs past the photo.
 */
export function clampImage(view: Size, img: Size, zoom: number, pan: Pt, frame: Rect): { zoom: number; pan: Pt } {
  const base = baseScale(view, img);
  const need = Math.max(frame.w / (img.w * base), frame.h / (img.h * base));
  const z = clamp(zoom, Math.max(1, need), MAX_ZOOM);
  const w = img.w * base * z;
  const h = img.h * base * z;
  return {
    zoom: z,
    pan: {
      x: clamp(pan.x, frame.x + frame.w - view.w / 2 - w / 2, frame.x - view.w / 2 + w / 2),
      y: clamp(pan.y, frame.y + frame.h - view.h / 2 - h / 2, frame.y - view.h / 2 + h / 2),
    },
  };
}

/** Pan/zoom after a pinch: the photo point under the starting midpoint follows the current midpoint. */
export function pinchTransform(view: Size, start: { zoom: number; pan: Pt; mid: Pt; dist: number }, mid: Pt, dist: number) {
  const zoom = start.zoom * (dist / Math.max(1, start.dist));
  const k = zoom / start.zoom;
  const cx = view.w / 2;
  const cy = view.h / 2;
  return {
    zoom,
    pan: { x: mid.x - cx - (start.mid.x - cx - start.pan.x) * k, y: mid.y - cy - (start.mid.y - cy - start.pan.y) * k },
  };
}

/** Convert the frame to a crop box in photo pixels (clamped to the photo). */
export function toCropPixels(frame: Rect, photo: Rect, img: Size) {
  const k = img.w / photo.w;
  const originX = clamp(Math.round((frame.x - photo.x) * k), 0, img.w - 1);
  const originY = clamp(Math.round((frame.y - photo.y) * k), 0, img.h - 1);
  const width = clamp(Math.round(frame.w * k), 1, img.w - originX);
  const height = clamp(Math.round(frame.h * k), 1, img.h - originY);
  return { originX, originY, width, height };
}
