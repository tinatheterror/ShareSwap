import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, itemConditionVerifications, items, notifications, pool, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { Client, startApp } from "./auth-test-client.js";
import { rederiveVerifiedConditionRatings } from "./condition-rating-repair.js";
import { recommendationEngine } from "./recommendation-engine.js";

// Admin condition verification is retired: the owner's condition word is the only source of truth. The endpoints are gone, nothing writes
// item_condition_verifications or items.is_condition_verified any more, the +10 "Verified condition" bonus is gone, and the stored
// number of an item an admin had verified is put back in line with its word.

const UNIQUE = `cond-retired-${Date.now()}`;
const PASSWORD = "Retired!42";
const userIds: number[] = [];
const itemIds: number[] = [];
let baseUrl: string;
let closeServer: () => Promise<void>;
let ownerId: number;
let itemId: number;

async function makeUser(label: string, isAdmin: boolean) {
  const [row] = await db.insert(users).values({ username: `${UNIQUE}-${label}`, password: await hashPassword(PASSWORD), emailVerified: true, isAdmin }).returning();
  userIds.push(row.id);
  return row;
}

async function signIn(label: string, isAdmin: boolean) {
  const user = await makeUser(label, isAdmin);
  const client = new Client(baseUrl);
  assert.equal((await client.post("/api/login", { username: user.username, password: PASSWORD })).status, 200);
  await client.fetchCsrfToken();
  return client;
}

async function makeItem(label: string, values: Partial<typeof items.$inferInsert> = {}) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-${label}`, description: "x", conditionRating: 7, condition: "Good", photos: [], isAvailable: true, shareCoinsReward: "0", ...values,
  }).returning();
  itemIds.push(item.id);
  return item;
}

const verificationRows = (id: number) => db.select().from(itemConditionVerifications).where(eq(itemConditionVerifications.itemId, id));
const reload = async (id: number) => (await db.select().from(items).where(eq(items.id, id)))[0];

before(async () => {
  ({ baseUrl, close: closeServer } = await startApp());
  ownerId = (await makeUser("owner", false)).id;
  itemId = (await makeItem("item", { conditionRating: 3, condition: "Well Loved" })).id;
});

after(async () => {
  try {
    if (itemIds.length) {
      await db.delete(itemConditionVerifications).where(inArray(itemConditionVerifications.itemId, itemIds));
      await db.delete(items).where(inArray(items.id, itemIds));
    }
    if (userIds.length) {
      await db.delete(notifications).where(inArray(notifications.userId, userIds));
      await db.delete(users).where(inArray(users.id, userIds));
    }
  } finally {
    await closeServer?.();
    await pool.end();
  }
});

test("the verification endpoints are gone, even for an admin, and nothing is written", async () => {
  const admin = await signIn("admin", true);
  const post = await admin.post(`/api/items/${itemId}/verify-condition`, { actualConditionRating: 10, status: "approved", notes: "Looks right" });
  assert.equal(post.status, 404);
  assert.equal((await admin.get(`/api/items/${itemId}/verifications`)).status, 404);
  assert.equal((await verificationRows(itemId)).length, 0);
  const item = await reload(itemId);
  assert.equal(item.isConditionVerified, false);
  assert.equal(item.conditionRating, 3, "the admin's number never reached the item");
  assert.equal(item.condition, "Well Loved");
});

test("an item's detail no longer carries a verified flag, and listing writes no verification", async () => {
  const viewer = await signIn("viewer", false);
  const res = await viewer.get(`/api/items/${itemId}`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.equal("isConditionVerified" in body, false);
  assert.equal((await verificationRows(itemId)).length, 0);
});

test("the recommendation score has no 'Verified condition' bonus, even for an item whose old verified flag is set", async () => {
  const viewerId = (await makeUser("rec-viewer", false)).id;
  const flagged = await makeItem("flagged", { isConditionVerified: true, conditionRating: 10, condition: "New / Like New", latitude: "45.4", longitude: "-75.7", isLendable: true });
  const recommended = await recommendationEngine.getRecommendations(viewerId, 100000);
  const mine = recommended.find((item: { id: number }) => item.id === flagged.id);
  assert.ok(mine, "the item is recommended (excellent condition and a location are enough)");
  assert.ok(!mine.recommendationReasons.includes("Verified condition"));
  assert.ok(mine.recommendationReasons.includes("Excellent condition"));
});

test("an item an admin had verified gets its number back from its condition word; everything else is left alone", async () => {
  const [good, fair, noWord, plain, flagOnly] = await Promise.all([
    makeItem("overwritten-approved", { condition: "Good", conditionRating: 10 }), // an admin approved a 10 on a "Good" item
    makeItem("overwritten-pending", { condition: "Fair", conditionRating: 9 }), // only a pending verification row: not an approval
    makeItem("no-word", { condition: null, conditionRating: 9, isConditionVerified: true }), // no word to follow: untouched
    makeItem("unverified", { condition: "Good", conditionRating: 10 }), // never verified: untouched
    makeItem("flag-only", { condition: "Well Loved", conditionRating: 10, isConditionVerified: true }), // verified flag without a row
  ]);
  await db.insert(itemConditionVerifications).values([
    { itemId: good.id, verifierId: ownerId, actualConditionRating: 10, status: "approved", notes: "kept", photos: ["/api/private-files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"] },
    { itemId: fair.id, verifierId: ownerId, actualConditionRating: 9, status: "pending" },
  ]);
  await db.update(items).set({ isConditionVerified: true }).where(eq(items.id, good.id));

  await rederiveVerifiedConditionRatings();

  assert.equal((await reload(good.id)).conditionRating, 7, "Good is 7, not the admin's 10");
  assert.equal((await reload(fair.id)).conditionRating, 9, "a pending verification overwrote nothing");
  assert.equal((await reload(noWord.id)).conditionRating, 9, "no condition word: left as it was");
  assert.equal((await reload(plain.id)).conditionRating, 10, "never verified: left as it was");
  assert.equal((await reload(flagOnly.id)).conditionRating, 3, "Well Loved is 3");
  // The old verification record, with its photos, is kept (the dispute evidence bundle still reads it), and the flag is not changed.
  const [kept] = await verificationRows(good.id);
  assert.equal(kept.photos?.[0], "/api/private-files/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal((await reload(good.id)).isConditionVerified, true);

  // Running it again changes nothing.
  await rederiveVerifiedConditionRatings();
  assert.equal((await reload(good.id)).conditionRating, 7);
  assert.equal((await reload(flagOnly.id)).conditionRating, 3);
});
