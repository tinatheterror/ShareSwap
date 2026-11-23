/**
 * Removes metadata (EXIF, GPS location, XMP, IPTC, comments, timestamps, camera and phone details) from image files without
 * re-encoding them, so the picture itself is byte-for-byte what the member uploaded.
 *
 *   - every photo we store goes through this (storage.ts), so listing, profile and evidence photos carry no location;
 *   - every photo we send to OpenAI goes through this too.
 *
 * Supported: JPEG, PNG, WebP, GIF. Anything else is refused (UnsupportedImageError) rather than passed along unchecked.
 *
 * JPEG keeps one thing from EXIF: the Orientation tag. Phones often store photos sideways and rely on it; without it the picture
 * would show rotated. It is rewritten as a tiny EXIF block that holds nothing else.
 */
export class UnsupportedImageError extends Error {
  constructor(message = "Unsupported or damaged image") {
    super(message);
    this.name = "UnsupportedImageError";
  }
}

export type ImageType = "jpeg" | "png" | "webp" | "gif";

export function sniffImageType(buf: Buffer): ImageType | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  if (buf.length >= 6 && (buf.toString("latin1", 0, 6) === "GIF87a" || buf.toString("latin1", 0, 6) === "GIF89a")) return "gif";
  return null;
}

export const MIME_FOR_TYPE: Record<ImageType, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif" };

export function stripImageMetadata(input: Buffer): Buffer {
  const type = sniffImageType(input);
  if (!type) throw new UnsupportedImageError();
  try {
    if (type === "jpeg") return stripJpeg(input);
    if (type === "png") return stripPng(input);
    if (type === "webp") return stripWebp(input);
    return stripGif(input);
  } catch (error) {
    if (error instanceof UnsupportedImageError) throw error;
    throw new UnsupportedImageError();
  }
}

function need(ok: boolean) {
  if (!ok) throw new UnsupportedImageError();
}

// ── JPEG ────────────────────────────────────────────────────────────────────────────────────────

/** Orientation (1-8) from an EXIF APP1 payload, or 1 when absent or unreadable. */
function exifOrientation(payload: Buffer): number {
  if (payload.length < 14 || payload.toString("latin1", 0, 6) !== "Exif\0\0") return 1;
  const tiff = payload.subarray(6);
  const little = tiff.toString("latin1", 0, 2) === "II";
  if (!little && tiff.toString("latin1", 0, 2) !== "MM") return 1;
  const u16 = (o: number) => (o + 2 <= tiff.length ? (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o)) : -1);
  const u32 = (o: number) => (o + 4 <= tiff.length ? (little ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o)) : -1);
  if (u16(2) !== 42) return 1;
  const ifd = u32(4);
  const count = ifd < 0 ? -1 : u16(ifd);
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    if (u16(entry) === 0x0112 && u16(entry + 2) === 3) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

/** An APP1 segment that holds only the Orientation tag. */
function orientationSegment(orientation: number): Buffer {
  const seg = Buffer.alloc(36);
  seg[0] = 0xff;
  seg[1] = 0xe1;
  seg.writeUInt16BE(34, 2);
  seg.write("Exif\0\0", 4, "latin1");
  seg.write("MM", 10, "latin1");
  seg.writeUInt16BE(42, 12);
  seg.writeUInt32BE(8, 14);
  seg.writeUInt16BE(1, 18); // one entry
  seg.writeUInt16BE(0x0112, 20); // Orientation
  seg.writeUInt16BE(3, 22); // SHORT
  seg.writeUInt32BE(1, 24);
  seg.writeUInt16BE(orientation, 28);
  return seg;
}

function stripJpeg(buf: Buffer): Buffer {
  const kept: Buffer[] = [];
  let orientation = 1;
  let pos = 2; // after SOI
  let sawScan = false;

  while (pos < buf.length) {
    need(buf[pos] === 0xff);
    while (buf[pos + 1] === 0xff) pos++; // fill bytes
    const marker = buf[pos + 1];
    if (marker === 0xd9) break; // EOI before any scan: nothing more
    need(pos + 4 <= buf.length);
    const len = buf.readUInt16BE(pos + 2);
    need(len >= 2 && pos + 2 + len <= buf.length);
    const segment = buf.subarray(pos, pos + 2 + len);
    const payload = buf.subarray(pos + 4, pos + 2 + len);

    let keep = true;
    if (marker === 0xe1) {
      if (orientation === 1) orientation = exifOrientation(payload);
      keep = false; // EXIF and XMP
    } else if (marker === 0xe2) {
      keep = payload.toString("latin1", 0, 12) === "ICC_PROFILE\0"; // colour profile only (drops MPF and friends)
    } else if (marker === 0xe0 || marker === 0xee) {
      keep = true; // JFIF header, Adobe colour transform
    } else if ((marker >= 0xe3 && marker <= 0xef) || marker === 0xfe) {
      keep = false; // IPTC/Photoshop, vendor blocks, comments
    }
    if (keep) kept.push(segment);
    pos += 2 + len;

    if (marker === 0xda) {
      // Start of scan: copy entropy-coded data and any later segments (progressive scans) up to the End Of Image marker.
      sawScan = true;
      let end = pos;
      let done = false;
      while (end < buf.length && !done) {
        if (buf[end] !== 0xff) {
          end++;
          continue;
        }
        const next = buf[end + 1];
        if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
          end += next === 0xff ? 1 : 2;
        } else if (next === 0xd9) {
          done = true;
        } else {
          // Another marker between scans (DHT, SOS, ...): it has a length, skip over it.
          need(end + 4 <= buf.length);
          const segLen = buf.readUInt16BE(end + 2);
          need(segLen >= 2);
          end += 2 + segLen;
        }
      }
      need(done);
      kept.push(buf.subarray(pos, end), Buffer.from([0xff, 0xd9]));
      pos = buf.length; // everything after EOI (trailers, embedded previews) is dropped
      break;
    }
  }
  need(sawScan);

  const out: Buffer[] = [Buffer.from([0xff, 0xd8])];
  let at = 0;
  while (at < kept.length && kept[at][1] === 0xe0) out.push(kept[at++]); // JFIF stays first
  if (orientation > 1) out.push(orientationSegment(orientation));
  out.push(...kept.slice(at));
  return Buffer.concat(out);
}

// ── PNG ─────────────────────────────────────────────────────────────────────────────────────────

const PNG_DROP = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);

function stripPng(buf: Buffer): Buffer {
  const out: Buffer[] = [buf.subarray(0, 8)];
  let pos = 8;
  let sawEnd = false;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString("latin1", pos + 4, pos + 8);
    const total = 12 + len;
    need(pos + total <= buf.length);
    if (!PNG_DROP.has(type)) out.push(buf.subarray(pos, pos + total));
    pos += total;
    if (type === "IEND") {
      sawEnd = true;
      break; // anything after IEND is dropped
    }
  }
  need(sawEnd);
  return Buffer.concat(out);
}

// ── WebP ────────────────────────────────────────────────────────────────────────────────────────

function stripWebp(buf: Buffer): Buffer {
  const riffEnd = Math.min(buf.length, 8 + buf.readUInt32LE(4));
  const chunks: Buffer[] = [];
  let pos = 12;
  while (pos + 8 <= riffEnd) {
    const fourcc = buf.toString("latin1", pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    const total = 8 + size + (size % 2);
    need(pos + 8 + size <= buf.length);
    let chunk = buf.subarray(pos, Math.min(pos + total, buf.length));
    if (fourcc === "EXIF" || fourcc === "XMP ") {
      pos += total;
      continue;
    }
    if (fourcc === "VP8X" && size >= 1) {
      chunk = Buffer.from(chunk);
      chunk[8] &= ~(0x08 | 0x04); // flags: no EXIF, no XMP
    }
    chunks.push(chunk);
    pos += total;
  }
  need(chunks.length > 0);
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(4 + body.length, 4);
  header.write("WEBP", 8, "latin1");
  return Buffer.concat([header, body]);
}

// ── GIF ─────────────────────────────────────────────────────────────────────────────────────────

function skipSubBlocks(buf: Buffer, from: number): number {
  let pos = from;
  while (true) {
    need(pos < buf.length);
    const size = buf[pos];
    pos += 1 + size;
    if (size === 0) return pos;
  }
}

function stripGif(buf: Buffer): Buffer {
  need(buf.length >= 13);
  const out: Buffer[] = [];
  const flags = buf[10];
  let pos = 13 + (flags & 0x80 ? 3 * (1 << ((flags & 0x07) + 1)) : 0);
  out.push(buf.subarray(0, pos));
  let sawTrailer = false;
  while (pos < buf.length) {
    const block = buf[pos];
    if (block === 0x3b) {
      out.push(buf.subarray(pos, pos + 1));
      sawTrailer = true;
      break;
    }
    if (block === 0x21) {
      need(pos + 2 <= buf.length);
      const label = buf[pos + 1];
      const end = skipSubBlocks(buf, pos + 2);
      let keep = label !== 0xfe; // comments out
      if (label === 0xff) {
        const id = buf.toString("latin1", pos + 3, pos + 14);
        keep = id === "NETSCAPE2.0" || id === "ANIMEXTS1.0"; // looping only; XMP and other application data out
      }
      if (keep) out.push(buf.subarray(pos, end));
      pos = end;
    } else if (block === 0x2c) {
      need(pos + 10 <= buf.length);
      const local = buf[pos + 9];
      const header = 10 + (local & 0x80 ? 3 * (1 << ((local & 0x07) + 1)) : 0) + 1; // + LZW minimum code size
      const end = skipSubBlocks(buf, pos + header);
      out.push(buf.subarray(pos, end));
      pos = end;
    } else {
      throw new UnsupportedImageError();
    }
  }
  need(sawTrailer);
  return Buffer.concat(out);
}

// ── Data URLs (what the apps send for AI features) ──────────────────────────────────────────────

const DATA_URL = /^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i;

/** A base64 image data URL with its metadata removed, or null when it is not an image we can clean. */
export function stripDataUrl(url: string): string | null {
  const match = DATA_URL.exec(url);
  if (!match) return null;
  try {
    const clean = stripImageMetadata(Buffer.from(match[1], "base64"));
    return `data:${MIME_FOR_TYPE[sniffImageType(clean)!]};base64,${clean.toString("base64")}`;
  } catch {
    return null;
  }
}

/**
 * An image reference that is safe to hand to OpenAI. A data URL is cleaned (and dropped, as null, if it cannot be). A link to a file
 * we stored is passed on as it is: uploads are cleaned when they are stored.
 */
export function imageUrlForAi(url: string): string | null {
  return url.startsWith("data:") ? stripDataUrl(url) : url;
}

/** A multipart upload turned into a data URL for OpenAI, cleaned. Null when the file is not an image we can clean. */
export function bufferToCleanDataUrl(buffer: Buffer): string | null {
  try {
    const clean = stripImageMetadata(buffer);
    return `data:${MIME_FOR_TYPE[sniffImageType(clean)!]};base64,${clean.toString("base64")}`;
  } catch {
    return null;
  }
}
