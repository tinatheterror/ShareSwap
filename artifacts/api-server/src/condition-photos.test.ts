import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, pool, transactionConditionPhotos, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { CONDITION_PHOTOS_MAX, conditionOpen, conditionPhotosFor } from "./condition-photos.js";

// Pickup condition photos survive the removal of "Report a problem": they are their own small feature (condition-photos.ts), kept as
// evidence for a later claim. Nothing here opens a dispute or pauses a request.

const UNIQUE = `condition-photos-${Date.now()}`;
const PASSWORD = "ConditionPhotos!42";
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
let close: () => Promise<void>;
let owner: Client;
let borrower: Client;
let stranger: Client;
let ownerId: number;
let borrowerId: number;

async function request(type: string, status: string) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-${itemIds.length}`, description: "x", conditionRating: 4, photos: [], isLendable: true, isRentable: true, isAvailable: true, replacementValue: 100, shareCoinsReward: "0",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [row] = await db.insert(itemRequests).values({ itemId: item.id, requesterId: borrowerId, requestType: type, status } as any).returning({ id: itemRequests.id });
  requestIds.push(row.id);
  return row.id;
}

before(async () => {
  const password = await hashPassword(PASSWORD);
  const created = await db.insert(users).values(["owner", "borrower", "stranger"].map((role) => ({ username: `${UNIQUE}-${role}`, password, emailVerified: true }))).returning({ id: users.id, username: users.username });
  userIds.push(...created.map((u) => u.id));
  [ownerId, borrowerId] = [created[0].id, created[1].id];
  const started = await startApp();
  close = started.close;
  const signIn = async (username: string) => {
    const client = new Client(started.baseUrl);
    assert.equal((await client.post("/api/login", { username, password: PASSWORD })).status, 200);
    await client.fetchCsrfToken();
    return client;
  };
  [owner, borrower, stranger] = [await signIn(created[0].username), await signIn(created[1].username), await signIn(created[2].username)];
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(transactionConditionPhotos).where(inArray(transactionConditionPhotos.transactionId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await close();
    await pool.end();
  }
});

test("photos can be added at pickup of a borrow or rental, and never for a swap or once the item is back", () => {
  for (const status of ["ACCEPTED", "DEPOSIT_CONFIRMED", "IN_PROGRESS"]) {
    assert.equal(conditionOpen("borrow", status), true, `borrow ${status}`);
    assert.equal(conditionOpen("rent", status), true, `rent ${status}`);
    assert.equal(conditionOpen("swap", status), false, `swap ${status}`);
  }
  for (const status of ["PENDING", "RETURN_REQUESTED", "COMPLETED", "CANCELLED"]) assert.equal(conditionOpen("borrow", status), false, status);
  assert.equal(conditionOpen(null, "ACCEPTED"), false, "a gift has none");
  assert.equal(CONDITION_PHOTOS_MAX, 5);
});

test("both people can read the photos and whether more can be added; anyone else is refused", async () => {
  const id = await request("BORROW", "DEPOSIT_CONFIRMED");
  await db.insert(transactionConditionPhotos).values({ transactionId: id, userId: borrowerId, url: "/api/private-files/test-token" });
  for (const who of [owner, borrower]) {
    const response = await who.get(`/api/requests/${id}/condition-photos`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as { canAdd: boolean; max: number; requestType: string; photos: { mine: boolean }[] };
    assert.deepEqual([body.canAdd, body.max, body.photos.length], [true, 5, 1]);
    assert.match(body.requestType, /^(BORROW|RENT)$/, "the type is sent so the apps can say Renter's or Borrower's photos");
  }
  const mine = ((await (await borrower.get(`/api/requests/${id}/condition-photos`)).json()) as any).photos[0].mine;
  const theirs = ((await (await owner.get(`/api/requests/${id}/condition-photos`)).json()) as any).photos[0].mine;
  assert.deepEqual([mine, theirs], [true, false]);
  assert.equal((await stranger.get(`/api/requests/${id}/condition-photos`)).status, 403);
  assert.equal((await owner.get("/api/requests/999999999/condition-photos")).status, 404);
});

test("once the item is back the photos can still be read but not added or removed", async () => {
  const id = await request("BORROW", "RETURN_REQUESTED");
  const [photo] = await db.insert(transactionConditionPhotos).values({ transactionId: id, userId: borrowerId, url: "/api/private-files/test-token-2" }).returning();
  const read = (await (await borrower.get(`/api/requests/${id}/condition-photos`)).json()) as { canAdd: boolean; photos: unknown[] };
  assert.deepEqual([read.canAdd, read.photos.length], [false, 1]);
  assert.equal((await borrower.delete(`/api/requests/${id}/condition-photos/${photo.id}`)).status, 409);
  assert.equal((await db.select().from(transactionConditionPhotos).where(eq(transactionConditionPhotos.id, photo.id))).length, 1);
});

test("a person removes only their own photo while pickup is open, and the request is never paused", async () => {
  const id = await request("RENT", "ACCEPTED");
  const [mine] = await db.insert(transactionConditionPhotos).values({ transactionId: id, userId: borrowerId, url: "/api/private-files/mine" }).returning();
  const [theirs] = await db.insert(transactionConditionPhotos).values({ transactionId: id, userId: ownerId, url: "/api/private-files/theirs" }).returning();
  assert.equal((await owner.delete(`/api/requests/${id}/condition-photos/${mine.id}`)).status, 404, "not the owner's photo");
  assert.equal((await borrower.delete(`/api/requests/${id}/condition-photos/${mine.id}`)).status, 200);
  assert.equal((await borrower.delete(`/api/requests/${id}/condition-photos/${theirs.id}`)).status, 404);
  assert.equal((await db.select({ s: itemRequests.status }).from(itemRequests).where(eq(itemRequests.id, id)))[0].s, "ACCEPTED");
});

test("a gift has no condition photos to add, and the old problem-report routes are gone", async () => {
  const gift = await request("GIFT", "ACCEPTED");
  assert.equal(((await (await owner.get(`/api/requests/${gift}/condition-photos`)).json()) as { canAdd: boolean }).canAdd, false);
  const id = await request("BORROW", "IN_PROGRESS");
  assert.equal((await borrower.get(`/api/requests/${id}/problem-report`)).status, 404);
  assert.equal((await borrower.post(`/api/requests/${id}/problem-report`, { reason: "other", details: "something is wrong here" })).status, 404);
  assert.equal((await borrower.postForm(`/api/requests/${id}/problem-report/photos`, new FormData())).status, 404);
  assert.equal((await owner.get(`/api/admin/requests/${id}/problem-reports`)).status, 404);
  assert.equal((await owner.get("/api/admin/handoff-disputes")).status, 404);
  assert.equal((await db.select({ s: itemRequests.status }).from(itemRequests).where(eq(itemRequests.id, id)))[0].s, "IN_PROGRESS");
});

test("a claim screen gets who added each photo and when, and only its two people or an admin can reach them", async () => {
  const id = await request("BORROW", "IN_PROGRESS");
  await db.insert(transactionConditionPhotos).values({ transactionId: id, userId: ownerId, url: "/api/private-files/owner-photo" });
  await db.insert(transactionConditionPhotos).values({ transactionId: id, userId: borrowerId, url: "/api/private-files/borrower-photo" });
  for (const who of [owner, borrower]) {
    const photos = ((await (await who.get(`/api/requests/${id}/condition-photos`)).json()) as { photos: { by: string; stage: string; url: string; mine: boolean; at: string; userId?: number }[] }).photos;
    assert.deepEqual(photos.map((p) => [p.by, p.stage]), [["owner", "pickup"], ["requester", "pickup"]]);
    assert.ok(photos.every((p) => p.url.startsWith("/api/private-files/") && p.at && p.userId === undefined), "private-file URLs only, no uploader ids or storage keys");
  }
  assert.equal((await stranger.get(`/api/requests/${id}/condition-photos`)).status, 403);
  // The admin read refuses everyone who is not an admin (a test file must not create admin users, so the admin path is read through the helper).
  assert.equal((await owner.get(`/api/admin/requests/${id}/condition-photos`)).status, 403);
  assert.equal((await stranger.get(`/api/admin/requests/${id}/condition-photos`)).status, 403);
  const forAdmin = await conditionPhotosFor(id, null);
  assert.deepEqual(forAdmin.map((p) => [p.by, p.mine]), [["owner", false], ["requester", false]]);
  assert.deepEqual(await conditionPhotosFor(999999999, null), []);
});
