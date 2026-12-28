import { RING_RADIUS, dimPathWithHole } from "../tourDim";

describe("the dimming around the tour's ring", () => {
  const hole = { x: 40, y: 700, width: 60, height: 70 };
  const path = dimPathWithHole(390, 844, hole);

  test("covers the whole screen and cuts one opening", () => {
    expect(path.startsWith("M0 0H390V844H0Z")).toBe(true);
    expect((path.match(/M/g) ?? []).length).toBe(2);
  });

  test("the opening has rounded corners of the ring's radius, not square ones", () => {
    const arcs = path.match(/A16 16 0 0 1/g) ?? [];
    expect(arcs).toHaveLength(4);
    expect(RING_RADIUS).toBe(16);
    expect(path).toContain("M56 700H84"); // starts after the top-left corner and runs along the top edge
  });

  test("the opening is exactly the ring's rectangle", () => {
    expect(path).toContain("A16 16 0 0 1 100 716"); // top-right corner ends at x+width
    expect(path).toContain("V754"); // down the right edge to y+height-radius
    expect(path).toContain("H56A16 16 0 0 1 40 754"); // bottom-left corner ends at x
  });

  test("a ring smaller than twice the radius gets a smaller radius instead of a broken shape", () => {
    expect(dimPathWithHole(390, 844, { x: 10, y: 10, width: 20, height: 20 })).toContain("A10 10 0 0 1");
  });
});
