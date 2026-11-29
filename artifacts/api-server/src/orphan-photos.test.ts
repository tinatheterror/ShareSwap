import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { listPublicImages } from "./storage.js";
import {
  cleanupOrphanPhotos, ORPHAN_PHOTO_MAX_DELETIONS, ORPHAN_PHOTO_MIN_AGE_MS, referencedImageUrls, type OrphanPhotoDeps,
} from "./orphan-photo-cleanup.js";
import { resolveOrphanPhotoCleanupEnvMode } from "./job-switches.js";

// Photos are stored before the rest of a save is known to succeed. When the owner cancels the "will decline N pending requests"
// warning, or the save fails, the files that attempt stored are deleted again. A daily sweep removes public photos older than 24 hours
// that no column in the database mentions, whatever the reason they were left behind.

const UNIQUE = `orphan-photos-${Date.now()}`;
const PASSWORD = "OrphanPhotos!42";
const DAY = 24 * 3_600_000;
const UPLOADS = "./uploads";
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
const madeFiles: string[] = [];
let close: () => Promise<void>;
let owner: Client;
let ownerId: number;
let borrowerId: number;

before(async () => {
  const password = await hashPassword(PASSWORD);
  const [o, b] = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, displayName: "Olive Owner", password, emailVerified: true },
    { username: `${UNIQUE}-borrower`, displayName: "Bo Borrower", password, emailVerified: true },
  ]).returning({ id: users.id });
  [ownerId, borrowerId] = [o.id, b.id];
  userIds.push(o.id, b.id);
  const app = await startApp();
  close = app.close;
  owner = new Client(app.baseUrl);
  await owner.fetchCsrfToken();
  assert.equal((await owner.post("/api/login", { username: `${UNIQUE}-owner`, password: PASSWORD })).status, 200);
  await owner.fetchCsrfToken();
});

after(async () => {
  try {
    for (const file of madeFiles) { try { fs.unlinkSync(file); } catch { /* already gone */ } }
    if (requestIds.length) {
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (itemIds.length) {
      await db.delete(notifications).where(inArray(notifications.itemId, itemIds));
      await db.delete(items).where(inArray(items.id, itemIds));
    }
    await db.delete(notifications).where(inArray(notifications.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await close();
    await pool.end();
  }
});

async function seedItem(photos: string[]) {
  const [item] = await db.insert(items).values({
    ownerId, name: "Camping stove", description: "A two burner stove, works perfectly", conditionRating: 4, condition: "Good", photos,
    isAvailable: true, isLendable: false, isRentable: false, isSwappable: true, isGift: false, itemType: "Tools & DIY", originalValue: "$50–$199",
    tier: 2, country: "Canada", shareCoinsReward: "10", shareCoinPrice: "10.00",
  } as typeof items.$inferInsert).returning({ id: items.id });
  itemIds.push(item.id);
  return item.id;
}

async function seedPending(itemId: number) {
  const [row] = await db.insert(itemRequests).values({
    itemId, requesterId: borrowerId, requestType: "SWAP", status: "PENDING", swapOfferedItemIds: [], message: "hi",
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(row.id);
  return row.id;
}

/** The edit form's fields, as they are now, with the given new photos. */
async function editForm(newPhotos: number, existing: string[], over: Record<string, string> = {}) {
  const body = new FormData();
  const fields: Record<string, string> = {
    name: "Camping stove", description: "A two burner stove, works perfectly", itemType: "Tools & DIY", condition: "Good", originalValue: "$50–$199",
    isLendable: "false", isRentable: "false", isSwappable: "true", isGift: "false", ...over,
  };
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  body.append("existingPhotos", JSON.stringify(existing));
  for (let i = 0; i < newPhotos; i += 1) {
    const bytes = await sharp({ create: { width: 24, height: 24, channels: 3, background: { r: 80 + i * 40, g: 40, b: 40 } } }).jpeg().toBuffer();
    body.append("photos", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), `orphan-${i}.jpg`);
  }
  return body;
}

const filesNow = () => new Set(fs.existsSync(UPLOADS) ? fs.readdirSync(UPLOADS) : []);
const newFilesSince = (before: Set<string>) => [...filesNow()].filter((name) => !before.has(name));
async function waitUntil(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (check()) return true; await new Promise((r) => setTimeout(r, 25)); }
  return check();
}

/** A stored photo file as the uploads folder keeps it: a random name, then the upload time. */
function plantFile(ageMs: number, tag: string) {
  fs.mkdirSync(UPLOADS, { recursive: true });
  const name = `${UNIQUE}-${tag}-${Date.now() - ageMs}.jpg`;
  const file = path.join(UPLOADS, name);
  fs.writeFileSync(file, "x");
  madeFiles.push(file);
  return { url: `/uploads/${name}`, file };
}

// ── The edit that does not go through ───────────────────────────────────────────────────────────────────────

test("cancelling the 'will decline N pending requests' warning deletes the photos that attempt uploaded; confirming keeps them", async () => {
  const kept = plantFile(1_000, "kept");
  const id = await seedItem([kept.url]);
  const requestId = await seedPending(id);

  const beforeFiles = filesNow();
  const warned = await owner.patchForm(`/api/items/${id}`, await editForm(2, [kept.url]));
  assert.equal(warned.status, 409);
  assert.equal(((await warned.json()) as { code: string }).code, "PENDING_REQUESTS_WILL_BE_DECLINED");
  assert.ok(await waitUntil(() => newFilesSince(beforeFiles).length === 0), `the two uploaded photos were left behind: ${newFilesSince(beforeFiles).join(", ")}`);
  assert.equal(fs.existsSync(kept.file), true, "a photo the item already had is never touched");
  assert.deepEqual((await db.select({ photos: items.photos }).from(items).where(eq(items.id, id)))[0].photos, [kept.url]);
  assert.equal((await db.select().from(itemRequests).where(eq(itemRequests.id, requestId)))[0].status, "PENDING");

  // The owner confirms: the same photos are uploaded again, and this time they are kept and attached.
  const confirmed = await owner.patchForm(`/api/items/${id}`, await editForm(2, [kept.url], { confirmDeclinePending: "true" }));
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const photos = (await db.select({ photos: items.photos }).from(items).where(eq(items.id, id)))[0].photos;
  assert.equal(photos.length, 3);
  for (const url of photos) {
    const file = path.join(UPLOADS, path.basename(url));
    madeFiles.push(file);
    assert.equal(fs.existsSync(file), true, `${url} was kept`);
  }
});

test("a save that fails also deletes the photos that attempt uploaded", async () => {
  const kept = plantFile(1_000, "kept-fail");
  const id = await seedItem([kept.url]);
  const beforeFiles = filesNow();
  const refused = await owner.patchForm(`/api/items/${id}`, await editForm(1, [kept.url], { originalValue: "not a range" }));
  assert.equal(refused.status, 400);
  assert.equal(((await refused.json()) as { code: string }).code, "INVALID_ORIGINAL_VALUE");
  assert.ok(await waitUntil(() => newFilesSince(beforeFiles).length === 0), "the uploaded photo was left behind");
  assert.equal(fs.existsSync(kept.file), true);
  assert.deepEqual((await db.select({ photos: items.photos }).from(items).where(eq(items.id, id)))[0].photos, [kept.url]);
});

test("a successful save keeps what it uploaded", async () => {
  const id = await seedItem([]);
  const beforeFiles = filesNow();
  const saved = await owner.patchForm(`/api/items/${id}`, await editForm(1, []));
  assert.equal(saved.status, 200, await saved.clone().text());
  const created = newFilesSince(beforeFiles);
  assert.equal(created.length, 1);
  for (const name of created) madeFiles.push(path.join(UPLOADS, name));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(fs.existsSync(path.join(UPLOADS, created[0])), true);
  assert.deepEqual((await db.select({ photos: items.photos }).from(items).where(eq(items.id, id)))[0].photos, [`/uploads/${created[0]}`]);
});

// ── A photo the server cannot accept is a 400 that says so, not "something went wrong on our side" ─────────

test("a photo of an unsupported type is refused with a 400 and a message, and nothing is saved or left behind", async () => {
  const kept = plantFile(1_000, "kept-type");
  const id = await seedItem([kept.url]);
  const beforeFiles = filesNow();
  const body = await editForm(0, [kept.url]);
  body.append("photos", new Blob([new Uint8Array([1, 2, 3])], { type: "application/octet-stream" }), "photo-0.jpg");
  const refused = await owner.patchForm(`/api/items/${id}`, body);
  assert.equal(refused.status, 400);
  const answer = (await refused.json()) as { code: string; error: string; referenceId?: string };
  assert.equal(answer.code, "INVALID_IMAGE_TYPE");
  assert.match(answer.error, /application\/octet-stream/);
  assert.equal(answer.referenceId, undefined, "it is not a server error");
  assert.deepEqual(newFilesSince(beforeFiles), []);
  assert.deepEqual((await db.select({ photos: items.photos }).from(items).where(eq(items.id, id)))[0].photos, [kept.url]);
});

// ── The daily sweep ─────────────────────────────────────────────────────────────────────────────────────────

const old = (ms: number) => Date.now() - ORPHAN_PHOTO_MIN_AGE_MS - ms;

function fakeDeps(images: { url: string; uploadedAt: number }[]) {
  const removed: string[] = [];
  const deps: Partial<OrphanPhotoDeps> = {
    list: async () => images,
    remove: async (url) => { removed.push(url); },
    referenced: (urls) => referencedImageUrls(urls),
  };
  return { deps, removed };
}

test("the sweep deletes a photo older than 24 hours that nothing mentions, and nothing else", async () => {
  const stamp = `${UNIQUE}-sweep`;
  const attached = `/storage/images/${stamp}-attached-${old(1000)}.jpg`;
  const profile = `/storage/images/${stamp}-profile-${old(2000)}.jpg`;
  const orphan = `/storage/images/${stamp}-orphan-${old(3000)}.jpg`;
  const recent = `/storage/images/${stamp}-recent-${Date.now() - 60_000}.jpg`;
  const justUnder = `/storage/images/${stamp}-under-${Date.now() - ORPHAN_PHOTO_MIN_AGE_MS + 60_000}.jpg`;
  await seedItem([attached]);
  await db.update(users).set({ profilePhoto: profile }).where(eq(users.id, borrowerId));

  const { deps, removed } = fakeDeps([attached, profile, orphan, recent, justUnder].map((url) => ({ url, uploadedAt: Number(/-(\d{13})\.jpg$/.exec(url)![1]) })));
  const result = await cleanupOrphanPhotos({ dryRun: false, deps });
  assert.deepEqual(removed, [orphan]);
  assert.deepEqual(result, { listed: 5, old: 3, orphans: 1, deleted: 1, failed: 0, deferred: 0 });
  await db.update(users).set({ profilePhoto: null }).where(eq(users.id, borrowerId));
});

test("a dry run lists what it would delete and deletes nothing", async () => {
  const orphan = `/storage/images/${UNIQUE}-dry-${old(1000)}.jpg`;
  const { deps, removed } = fakeDeps([{ url: orphan, uploadedAt: old(1000) }]);
  const lines: string[] = [];
  const result = await cleanupOrphanPhotos({ dryRun: true, deps, log: (line) => lines.push(line) });
  assert.deepEqual(removed, []);
  assert.equal(result.orphans, 1);
  assert.equal(result.deleted, 0);
  assert.ok(lines.some((line) => line.includes(orphan)));
});

test("if the reference scan fails, nothing is deleted", async () => {
  const { deps, removed } = fakeDeps([{ url: `/storage/images/${UNIQUE}-scan-${old(1000)}.jpg`, uploadedAt: old(1000) }]);
  deps.referenced = async () => { throw new Error("database unavailable"); };
  await assert.rejects(cleanupOrphanPhotos({ dryRun: false, deps }), /database unavailable/);
  assert.deepEqual(removed, []);
});

test("one run deletes at most the per-run limit, oldest first, and leaves the rest for the next day", async () => {
  const images = Array.from({ length: ORPHAN_PHOTO_MAX_DELETIONS + 3 }, (_, i) => ({ url: `/storage/images/${UNIQUE}-cap-${i}.jpg`, uploadedAt: old(10_000 - i) }));
  const { deps, removed } = fakeDeps(images);
  deps.referenced = async () => new Set();
  const result = await cleanupOrphanPhotos({ dryRun: false, deps });
  assert.equal(removed.length, ORPHAN_PHOTO_MAX_DELETIONS);
  assert.equal(result.deferred, 3);
  assert.equal(removed[0], images[0].url, "the oldest goes first");
});

test("a failed delete is counted and does not stop the others", async () => {
  const images = [1, 2, 3].map((n) => ({ url: `/storage/images/${UNIQUE}-fail-${n}.jpg`, uploadedAt: old(n * 1000) }));
  const { deps } = fakeDeps(images);
  deps.referenced = async () => new Set();
  const removed: string[] = [];
  deps.remove = async (url) => { if (url.endsWith("-2.jpg")) throw new Error("nope"); removed.push(url); };
  const result = await cleanupOrphanPhotos({ dryRun: false, deps, log: () => {} });
  assert.equal(result.deleted, 2);
  assert.equal(result.failed, 1);
  assert.equal(removed.length, 2);
});

test("the real scan sees a URL in any column: an item's photo array, a user's profile photo, a text column", async () => {
  const stamp = `${UNIQUE}-refs`;
  const inItem = `/uploads/${stamp}-item-${old(1)}.jpg`;
  const inProfile = `/uploads/${stamp}-profile-${old(2)}.jpg`;
  const inText = `/uploads/${stamp}-text-${old(3)}.jpg`;
  const nowhere = `/uploads/${stamp}-none-${old(4)}.jpg`;
  await seedItem([inItem]);
  await db.update(users).set({ profilePhoto: inProfile }).where(eq(users.id, ownerId));
  await db.update(items).set({ description: `see https://shareswap.app${inText} for the box` }).where(eq(items.id, itemIds[itemIds.length - 1]));
  const found = await referencedImageUrls([inItem, inProfile, inText, nowhere]);
  assert.deepEqual([...found].sort(), [inItem, inProfile, inText].sort());
  await db.update(users).set({ profilePhoto: null }).where(eq(users.id, ownerId));
});

test("with real files: an old unreferenced upload is removed, a recent one and an attached one stay", async () => {
  const oldOrphan = plantFile(ORPHAN_PHOTO_MIN_AGE_MS + 5 * 60_000, "old-orphan");
  const attached = plantFile(ORPHAN_PHOTO_MIN_AGE_MS + 6 * 60_000, "old-attached");
  const recent = plantFile(60_000, "recent");
  await seedItem([attached.url]);
  const mine = new Set([oldOrphan.url, attached.url, recent.url]);
  // Only these files are in scope: the folder may hold other, older uploads that are not this test's to delete.
  const list = async () => (await listPublicImages()).filter((image) => mine.has(image.url));
  const result = await cleanupOrphanPhotos({ dryRun: false, deps: { list } });
  assert.equal(result.deleted, 1);
  assert.equal(fs.existsSync(oldOrphan.file), false);
  assert.equal(fs.existsSync(attached.file), true);
  assert.equal(fs.existsSync(recent.file), true);
});

test("the sweep is a dry run unless it is set to live: deleting files cannot be undone", () => {
  assert.equal(resolveOrphanPhotoCleanupEnvMode(undefined), "dry-run");
  assert.equal(resolveOrphanPhotoCleanupEnvMode(""), "dry-run");
  assert.equal(resolveOrphanPhotoCleanupEnvMode("typo"), "dry-run");
  assert.equal(resolveOrphanPhotoCleanupEnvMode("live"), "live");
  assert.equal(resolveOrphanPhotoCleanupEnvMode("off"), "off");
});
