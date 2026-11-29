import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inArray } from "drizzle-orm";
import { db, itemRequests, items, pool, securityClaims, users } from "@workspace/db";
import { ensureScheduledJobRunsTable, CLEAR_PAUSED_ITEMS_MARKER, clearLeftoverPausedItems } from "./startup-migrations.js";

// The one-off that makes leftover paused items available again: only an item that is unavailable for no other reason.

const UNIQUE = `clear-paused-${Date.now()}`;
const DAY = 24 * 3_600_000;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
let ownerId: number;
let inactiveOwnerId: number;
let deletingOwnerId: number;
let borrowerId: number;

const resetMarker = () => pool.query("DELETE FROM scheduled_job_runs WHERE job_name = $1", [CLEAR_PAUSED_ITEMS_MARKER]);
const availableOf = async (id: number) => (await pool.query("SELECT is_available FROM items WHERE id = $1", [id])).rows[0].is_available as boolean;

before(async () => {
  await ensureScheduledJobRunsTable();
  const rows = await db.insert(users).values([
    { username: `${UNIQUE}-owner`, displayName: "Owner", password: "x", emailVerified: true },
    { username: `${UNIQUE}-inactive`, displayName: "Inactive", password: "x", emailVerified: true, accountStatus: "deactivated" },
    { username: `${UNIQUE}-deleting`, displayName: "Deleting", password: "x", emailVerified: true, deletionRequestedAt: new Date() },
    { username: `${UNIQUE}-borrower`, displayName: "Borrower", password: "x", emailVerified: true },
  ] as any).returning({ id: users.id });
  [ownerId, inactiveOwnerId, deletingOwnerId, borrowerId] = rows.map((r) => r.id);
  userIds.push(...rows.map((r) => r.id));
});

after(async () => {
  try {
    await resetMarker();
    if (requestIds.length) {
      await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await pool.end();
  }
});

async function seed(extra: Record<string, unknown> = {}, owner = ownerId) {
  const [item] = await db.insert(items).values({
    ownerId: owner, name: "Paused thing", description: "x", conditionRating: 4, condition: "Good", photos: [], isAvailable: false,
    isLendable: true, shareCoinsReward: "1", shareCoinPrice: "1", ...extra,
  } as any).returning({ id: items.id });
  itemIds.push(item.id);
  return item.id;
}
async function seedRequest(itemId: number, status: string, requestType = "BORROW") {
  const [row] = await db.insert(itemRequests).values({ itemId, requesterId: borrowerId, requestType, status } as any).returning({ id: itemRequests.id });
  requestIds.push(row.id);
  return row.id;
}

test("only an item unavailable for no other reason is made available; it logs and returns exactly those ids, and runs once", async () => {
  const paused = await seed();
  const pausedWithEndedRequest = await seed();
  await seedRequest(pausedWithEndedRequest, "CANCELLED");
  const futureExpiry = await seed({ listingExpiresAt: new Date(Date.now() + 10 * DAY) });

  const deleted = await seed({ isDeleted: true });
  const expired = await seed({ listingExpiresAt: new Date(Date.now() - DAY) });
  const removed = await seed({ moderationStatus: "removed" });
  const swapped = await seed({ isSwapped: true });
  const gifted = await seed();
  await seedRequest(gifted, "COMPLETED", "GIFT");
  const inactive = await seed({}, inactiveOwnerId);
  const deleting = await seed({}, deletingOwnerId);
  const out = await seed();
  await seedRequest(out, "IN_PROGRESS");
  const asked = await seed();
  await seedRequest(asked, "PENDING");
  const claimed = await seed();
  const returned = await seedRequest(claimed, "RETURNED");
  await db.insert(securityClaims).values({ requestId: returned, ownerId, borrowerId, claimType: "damage", status: "OPEN", reason: "Dented", requestedAmount: "20.00" } as any);
  const alreadyAvailable = await seed({ isAvailable: true });

  await resetMarker();
  const logged: string[] = [];
  const originalLog = console.log;
  console.log = (...args: unknown[]) => { logged.push(args.join(" ")); };
  let changed: number[];
  try { changed = await clearLeftoverPausedItems(); } finally { console.log = originalLog; }

  const ours = new Set(itemIds);
  const mine = changed.filter((id) => ours.has(id));
  assert.deepEqual(mine, [paused, pausedWithEndedRequest, futureExpiry].sort((a, b) => a - b));
  for (const id of [paused, pausedWithEndedRequest, futureExpiry, alreadyAvailable]) assert.equal(await availableOf(id), true, `item ${id}`);
  for (const id of [deleted, expired, removed, swapped, gifted, inactive, deleting, out, asked, claimed]) assert.equal(await availableOf(id), false, `item ${id} stays unavailable`);
  const line = logged.find((l) => l.includes("paused items"));
  assert.ok(line && line.includes(`${changed.length} leftover`) && line.includes(String(paused)), String(line));

  // The marker makes it a one-off: an item paused later is not touched.
  await pool.query("UPDATE items SET is_available = false WHERE id = $1", [paused]);
  assert.deepEqual(await clearLeftoverPausedItems(), []);
  assert.equal(await availableOf(paused), false);

  // And it is harmless to run again for real (marker removed): the same items are picked, nothing else changes.
  await resetMarker();
  const again = (await clearLeftoverPausedItems()).filter((id) => ours.has(id));
  assert.deepEqual(again, [paused]);
  for (const id of [deleted, expired, removed, swapped, gifted, inactive, deleting, out, asked, claimed]) assert.equal(await availableOf(id), false);
});
