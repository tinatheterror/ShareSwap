import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import { db, items, notifications, users } from "@workspace/db";
import { hashPassword } from "./auth.js";
import { notifySwapMatches, wantedTextMatchesName } from "./swap-match.js";

const UNIQUE = `swap-match-${Date.now()}`;
const userIds: number[] = [];
let wanterId: number;
let listerId: number;

const base = { description: "x", photos: [], conditionRating: 5, shareCoinsReward: "1", isAvailable: true, isSwappable: true, swapNotifyOnMatch: true };
async function listing(ownerId: number, name: string, wanted: string | null) {
  const [row] = await db.insert(items).values({ ...base, name, ownerId, swapDesiredItem: wanted }).returning();
  return row;
}
const swapMatches = (userId: number) => db.select().from(notifications).where(eq(notifications.userId, userId));

before(async () => {
  const password = await hashPassword("SwapMatch!42");
  const stamp = String(Date.now() % 1000000);
  const rows = await db
    .insert(users)
    .values([
      { username: `${UNIQUE}-w@example.com`, email: `${UNIQUE}-w@example.com`, handle: `W${stamp}`, password, emailVerified: true, authProvider: "local" },
      { username: `${UNIQUE}-l@example.com`, email: `${UNIQUE}-l@example.com`, handle: `L${stamp}`, password, emailVerified: true, authProvider: "local" },
    ])
    .returning({ id: users.id });
  userIds.push(...rows.map((r) => r.id));
  [wanterId, listerId] = userIds;
});

after(async () => {
  await db.delete(notifications).where(inArray(notifications.userId, userIds));
  await db.delete(items).where(inArray(items.ownerId, userIds));
  await db.delete(users).where(inArray(users.id, userIds));
});

test("the wanted text matches whole words in the new item's name, not stray shared words", () => {
  assert.equal(wantedTextMatchesName("a rose mary plant", "citrus plant"), false);
  assert.equal(wantedTextMatchesName("a rose mary plant", "ice plant"), false);
  assert.equal(wantedTextMatchesName("a rose mary plant", "Rosemary plant in pot"), false);
  assert.equal(wantedTextMatchesName("a rose mary plant", "Rose Mary plant"), true);
  assert.equal(wantedTextMatchesName("a lamp", "Desk lamp"), true);
  assert.equal(wantedTextMatchesName("a lamp", "C-clamp"), false);
  assert.equal(wantedTextMatchesName("black wedge sandals size 5 women", "Black wedge sandals"), true);
  assert.equal(wantedTextMatchesName("black wedge sandals size 5 women", "Black boots"), false);
  assert.equal(wantedTextMatchesName("", "anything"), false);
  assert.equal(wantedTextMatchesName("   ", "anything"), false);
  assert.equal(wantedTextMatchesName(null, "anything"), false);
});

test("blank wanted text → no notification", async () => {
  await listing(wanterId, `${UNIQUE} blank blank`, null);
  await listing(wanterId, `${UNIQUE} blank spaces`, "   ");
  const newItem = await listing(listerId, "Citrus plant", null);
  assert.equal(await notifySwapMatches(newItem), 0);
  assert.equal((await swapMatches(wanterId)).length, 0);
});

test("a listing that only shares a word with the wanted text → no notification", async () => {
  await listing(wanterId, `${UNIQUE} rosemary swap`, "a rose mary plant");
  const newItem = await listing(listerId, "Ice plant", null);
  assert.equal(await notifySwapMatches(newItem), 0);
  assert.equal((await swapMatches(wanterId)).length, 0);
});

test("own listing → no notification", async () => {
  const mine = await listing(wanterId, `${UNIQUE} my lamp swap`, "a lamp");
  const own = await listing(wanterId, "Table lamp", null);
  assert.equal(await notifySwapMatches(own), 0);
  assert.equal((await swapMatches(wanterId)).length, 0);
  await db.delete(items).where(eq(items.id, mine.id));
});

test("a real match → exactly one notification, worded as agreed", async () => {
  await listing(wanterId, "Reading chair", "a lamp");
  const newItem = await listing(listerId, "Table lamp", null);
  assert.equal(await notifySwapMatches(newItem), 1);
  const rows = (await swapMatches(wanterId)).filter((n) => n.type === "swap_match");
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, "Possible swap match");
  assert.equal(rows[0].message, `"Table lamp" was just listed nearby. It may be what you're looking for.`);
  assert.equal(rows[0].itemId, newItem.id);  // Apps open a notification with an itemId and no requestId on that item, so tapping shows the new listing.
  assert.equal(rows[0].requestId, null);
});
