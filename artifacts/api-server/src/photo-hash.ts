import { createHash } from "node:crypto";
import sharp from "sharp";

/**
 * A fingerprint of what a photo looks like, not of its bytes, so the same picture matches itself after it is re-compressed, resized,
 * re-encoded by the phone or browser, picked again, or trimmed a little at the edges. Used to give the same item the same valuation.
 *
 * The fingerprint is 22 hex characters: a 64-bit difference hash (does each pixel of a 9x8 grey thumbnail brighten or darken towards its
 * neighbour: the picture's structure) followed by the thumbnail's average colour (so two plain, different-coloured pictures do not look
 * alike). Two photos match when their structure differs in at most MAX_STRUCTURE_BITS of the 64 bits and each average colour channel is
 * within MAX_COLOUR_STEP. Anything that cannot be decoded (a URL, a damaged file) is fingerprinted by its exact text and only matches itself.
 */
export const MAX_STRUCTURE_BITS = 10;
export const MAX_COLOUR_STEP = 24;

const W = 9;
const H = 8;

export async function photoHash(photo: string): Promise<string> {
  const exact = () => `x:${createHash("sha256").update(photo).digest("hex").slice(0, 22)}`;
  const match = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/is.exec(photo);
  if (!match) return exact();
  try {
    const { data } = await sharp(Buffer.from(match[1], "base64"), { failOn: "none" })
      .rotate() // the phone's orientation tag, so a sideways file and an upright one are the same picture
      .removeAlpha()
      .resize(W, H, { fit: "fill", kernel: "lanczos3" })
      .raw()
      .toBuffer({ resolveWithObject: true });
    const grey: number[] = [];
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < W * H; i += 1) {
      const [pr, pg, pb] = [data[i * 3], data[i * 3 + 1], data[i * 3 + 2]];
      r += pr; g += pg; b += pb;
      grey.push(0.299 * pr + 0.587 * pg + 0.114 * pb);
    }
    let bits = 0n;
    for (let y = 0; y < H; y += 1) {
      for (let x = 0; x < W - 1; x += 1) bits = (bits << 1n) | (grey[y * W + x] > grey[y * W + x + 1] ? 1n : 0n);
    }
    const n = W * H;
    const channel = (sum: number) => Math.round(sum / n).toString(16).padStart(2, "0");
    return bits.toString(16).padStart(16, "0") + channel(r) + channel(g) + channel(b);
  } catch {
    return exact();
  }
}

export const photoHashes = (photos: string[] | null | undefined): Promise<string[]> => Promise.all((photos ?? []).slice(0, 3).map(photoHash));

function bitCount(n: bigint): number {
  let count = 0;
  while (n) {
    count += Number(n & 1n);
    n >>= 1n;
  }
  return count;
}

/** True when two fingerprints are the same picture. */
export function samePhoto(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.startsWith("x:") || b.startsWith("x:") || a.length !== 22 || b.length !== 22) return false;
  if (bitCount(BigInt(`0x${a.slice(0, 16)}`) ^ BigInt(`0x${b.slice(0, 16)}`)) > MAX_STRUCTURE_BITS) return false;
  for (const at of [16, 18, 20]) {
    if (Math.abs(parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16)) > MAX_COLOUR_STEP) return false;
  }
  return true;
}

/** True when two sets of photos show the same pictures (any order, the same number of them). Nothing matches nothing: no photos never match. */
export function samePhotos(a: string[], b: string[]): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  const free = [...b];
  for (const hash of a) {
    const at = free.findIndex((other) => samePhoto(hash, other));
    if (at === -1) return false;
    free.splice(at, 1);
  }
  return true;
}
