import { clampImage, fitFrame, imageRect, moveFrame, pinchTransform, resizeFrame, toCropPixels } from "../cropGeometry";

const view = { w: 400, h: 400 };
const img = { w: 800, h: 400 }; // fits at scale 0.5 -> 400x200, centred
const photo = imageRect(view, img, 1, { x: 0, y: 0 });

describe("cropGeometry", () => {
  it("centres the photo in the viewport", () => {
    expect(photo).toEqual({ x: 0, y: 100, w: 400, h: 200 });
  });

  it("fits a square frame inside the photo", () => {
    expect(fitFrame(photo, 1)).toEqual({ x: 100, y: 100, w: 200, h: 200 });
  });

  it("keeps a dragged frame inside the photo", () => {
    const f = moveFrame({ x: 100, y: 100, w: 200, h: 200 }, 500, -500, photo);
    expect(f).toEqual({ x: 200, y: 100, w: 200, h: 200 });
  });

  it("resizes a free frame from a corner and stops at the photo edge", () => {
    const f = resizeFrame({ x: 100, y: 150, w: 100, h: 100 }, "br", 999, 999, null, photo);
    expect(f).toEqual({ x: 100, y: 150, w: 300, h: 150 });
  });

  it("keeps the ratio when resizing with a locked shape", () => {
    const f = resizeFrame({ x: 100, y: 100, w: 100, h: 100 }, "br", 40, 10, 1, photo);
    expect(f.w).toBeCloseTo(f.h);
    expect(f.x).toBe(100);
    expect(f.y).toBe(100);
  });

  it("never shrinks below the minimum size", () => {
    const f = resizeFrame({ x: 100, y: 100, w: 100, h: 100 }, "br", -90, -90, null, photo);
    expect(f.w).toBeGreaterThanOrEqual(64);
    expect(f.h).toBeGreaterThanOrEqual(64);
  });

  it("zooms the photo up until it covers the frame and clamps the pan", () => {
    const frame = { x: 0, y: 100, w: 400, h: 200 };
    const out = clampImage(view, img, 0.5, { x: 300, y: 300 }, frame);
    expect(out.zoom).toBe(1);
    expect(out.pan).toEqual({ x: 0, y: 0 });
  });

  it("pinch keeps the point under the fingers fixed", () => {
    const start = { zoom: 1, pan: { x: 0, y: 0 }, mid: { x: 300, y: 200 }, dist: 100 };
    const out = pinchTransform(view, start, { x: 300, y: 200 }, 200);
    expect(out.zoom).toBe(2);
    expect(out.pan).toEqual({ x: -100, y: 0 });
  });

  it("converts the frame to photo pixels", () => {
    expect(toCropPixels({ x: 100, y: 100, w: 200, h: 200 }, photo, img)).toEqual({ originX: 200, originY: 0, width: 400, height: 400 });
  });
});
