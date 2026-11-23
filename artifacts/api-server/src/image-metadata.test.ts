import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { bufferToCleanDataUrl, imageUrlForAi, sniffImageType, stripDataUrl, stripImageMetadata, UnsupportedImageError } from "./image-metadata";

const pixels = { create: { width: 40, height: 30, channels: 3 as const, background: { r: 200, g: 40, b: 40 } } };
const SECRET = "SECRET-LOCATION-NOTE";

async function jpegWithExif(orientation?: number) {
  return sharp(pixels)
    .jpeg()
    .withExif({ IFD0: { ImageDescription: SECRET }, IFD3: { GPSLatitudeRef: "N", GPSLongitudeRef: "W" } })
    .withMetadata(orientation ? { orientation } : {})
    .toBuffer();
}

test("JPEG: EXIF, GPS and comments are removed, the picture is untouched", async () => {
  const original = await jpegWithExif();
  assert.ok(original.includes(SECRET), "fixture carries the metadata");
  const clean = stripImageMetadata(original);
  assert.ok(!clean.includes(SECRET));
  assert.ok(!clean.includes("Exif"));
  const meta = await sharp(clean).metadata();
  assert.equal(meta.width, 40);
  assert.equal(meta.height, 30);
  assert.equal(meta.exif, undefined);
  assert.deepEqual(await sharp(clean).raw().toBuffer(), await sharp(original).raw().toBuffer(), "same pixels, no re-encode");
});

test("JPEG: the orientation survives, and nothing else from EXIF does", async () => {
  const clean = stripImageMetadata(await jpegWithExif(6));
  assert.ok(!clean.includes(SECRET));
  const meta = await sharp(clean).metadata();
  assert.equal(meta.orientation, 6);
  assert.ok((meta.exif?.length ?? 0) <= 40, "only the tiny orientation block remains");
});

test("JPEG: a trailer after the image (embedded previews, vendor data) is dropped", async () => {
  const original = await sharp(pixels).jpeg().toBuffer();
  const withTrailer = Buffer.concat([original, Buffer.from(`${SECRET}-TRAILER`)]);
  const clean = stripImageMetadata(withTrailer);
  assert.ok(!clean.includes(SECRET));
  assert.equal((await sharp(clean).metadata()).width, 40);
});

test("JPEG: progressive files still decode", async () => {
  const original = await sharp(pixels).jpeg({ progressive: true }).withExif({ IFD0: { ImageDescription: SECRET } }).toBuffer();
  const clean = stripImageMetadata(original);
  assert.ok(!clean.includes(SECRET));
  assert.equal((await sharp(clean).metadata()).width, 40);
});

test("PNG: text chunks and EXIF are removed", async () => {
  const original = await sharp(pixels).png().withExif({ IFD0: { ImageDescription: SECRET } }).toBuffer();
  assert.ok(original.includes(SECRET));
  const clean = stripImageMetadata(original);
  assert.ok(!clean.includes(SECRET));
  assert.equal((await sharp(clean).metadata()).height, 30);
});

test("WebP: EXIF is removed and the file still decodes", async () => {
  const original = await sharp(pixels).webp().withExif({ IFD0: { ImageDescription: SECRET } }).toBuffer();
  assert.ok(original.includes(SECRET));
  const clean = stripImageMetadata(original);
  assert.ok(!clean.includes(SECRET));
  assert.equal((await sharp(clean).metadata()).width, 40);
});

test("GIF: comments are removed, the image stays", async () => {
  const original = await sharp(pixels).gif().toBuffer();
  // Insert a comment extension right after the header + logical screen descriptor (+ colour table).
  const flags = original[10];
  const at = 13 + (flags & 0x80 ? 3 * (1 << ((flags & 0x07) + 1)) : 0);
  const note = Buffer.from(SECRET);
  const comment = Buffer.concat([Buffer.from([0x21, 0xfe, note.length]), note, Buffer.from([0x00])]);
  const withComment = Buffer.concat([original.subarray(0, at), comment, original.subarray(at)]);
  assert.ok(withComment.includes(SECRET));
  const clean = stripImageMetadata(withComment);
  assert.ok(!clean.includes(SECRET));
  assert.equal((await sharp(clean).metadata()).width, 40);
});

test("anything that is not a supported image is refused", () => {
  assert.equal(sniffImageType(Buffer.from("hello world, not an image")), null);
  assert.throws(() => stripImageMetadata(Buffer.from("hello world, not an image")), UnsupportedImageError);
  assert.throws(() => stripImageMetadata(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00])), UnsupportedImageError, "a cut-off JPEG");
});

test("data URLs are cleaned for OpenAI; unreadable ones are dropped", async () => {
  const original = await jpegWithExif();
  const url = `data:image/jpeg;base64,${original.toString("base64")}`;
  const clean = stripDataUrl(url)!;
  assert.ok(clean.startsWith("data:image/jpeg;base64,"));
  assert.ok(!Buffer.from(clean.split(",")[1], "base64").includes(SECRET));
  assert.equal(imageUrlForAi("data:image/jpeg;base64,AAAA"), null);
  assert.equal(imageUrlForAi("data:text/html;base64,AAAA"), null);
  assert.equal(imageUrlForAi("/storage/images/a.jpg"), "/storage/images/a.jpg");
  assert.equal(bufferToCleanDataUrl(Buffer.from("nope")), null);
  assert.ok(bufferToCleanDataUrl(original)!.startsWith("data:image/jpeg;base64,"));
});
