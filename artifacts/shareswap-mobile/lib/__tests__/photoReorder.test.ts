import { dropIndex, moveItem, shiftedIndex, slotPosition } from "../photoReorder";

describe("photoReorder", () => {
  it("lays slots out left to right, wrapping by column count", () => {
    expect(slotPosition(0, 3, 64, 10)).toEqual({ left: 0, top: 0 });
    expect(slotPosition(4, 3, 64, 10)).toEqual({ left: 74, top: 74 });
  });

  it("finds the slot under the dragged centre and clamps to the photos", () => {
    expect(dropIndex(100, 30, 4, 5, 64, 10)).toBe(1);
    expect(dropIndex(5, 100, 4, 5, 64, 10)).toBe(4);
    expect(dropIndex(900, 900, 4, 5, 64, 10)).toBe(4);
    expect(dropIndex(-50, -50, 4, 5, 64, 10)).toBe(0);
  });

  it("shifts neighbours out of the way", () => {
    // drag 0 -> 2: items 1 and 2 move up one slot
    expect([0, 1, 2, 3].map((i) => shiftedIndex(i, 0, 2))).toEqual([0, 0, 1, 3]);
    // drag 3 -> 1: items 1 and 2 move down one slot
    expect([0, 1, 2, 3].map((i) => shiftedIndex(i, 3, 1))).toEqual([0, 2, 3, 3]);
  });

  it("moves an item", () => {
    expect(moveItem(["a", "b", "c", "d"], 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(["a", "b", "c", "d"], 3, 0)).toEqual(["d", "a", "b", "c"]);
  });
});
