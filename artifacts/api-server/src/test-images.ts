import sharp from "sharp";

// Tests that upload photos need real images now (uploads are checked and have their metadata removed). Each label gets its own
// tiny JPEG, so two different labels are two different files. Bytes are what stripImageMetadata leaves, so they can be compared.
const POOL = await Promise.all(
  Array.from({ length: 16 }, (_, i) =>
    sharp({ create: { width: 8, height: 8, channels: 3, background: { r: (i * 16) % 256, g: (i * 37) % 256, b: (i * 91) % 256 } } }).jpeg().toBuffer(),
  ),
);
const labels = new Map<string, number>();

export function photoBytes(label: string): Buffer {
  if (!labels.has(label)) labels.set(label, labels.size);
  const index = labels.get(label)!;
  if (index >= POOL.length) throw new Error("test-images: too many distinct labels");
  return POOL[index];
}
