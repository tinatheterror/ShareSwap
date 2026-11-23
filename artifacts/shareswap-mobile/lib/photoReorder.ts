/** Grid maths for drag-to-reorder photo thumbnails (fixed-size slots filled left to right, top to bottom). */

export function slotPosition(index: number, cols: number, size: number, gap: number) {
  return { left: (index % cols) * (size + gap), top: Math.floor(index / cols) * (size + gap) };
}

/** Which slot a dragged thumb is over, given the position of its centre. */
export function dropIndex(cx: number, cy: number, cols: number, count: number, size: number, gap: number) {
  const col = Math.min(cols - 1, Math.max(0, Math.floor(cx / (size + gap))));
  const row = Math.max(0, Math.floor(cy / (size + gap)));
  return Math.min(count - 1, Math.max(0, row * cols + col));
}

/** Slot an untouched thumb occupies while `from` is being dragged over slot `to`. */
export function shiftedIndex(i: number, from: number, to: number) {
  if (from < to && i > from && i <= to) return i - 1;
  if (from > to && i >= to && i < from) return i + 1;
  return i;
}

/** The list after moving the item at `from` to `to`. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
