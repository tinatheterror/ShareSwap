import assert from "node:assert/strict";
import { after, test } from "node:test";
import { inArray } from "drizzle-orm";
import { db, itemRequests, items, pool, users } from "@workspace/db";
import { CANCELLATION_FLAG_THRESHOLD, CANCELLATION_FLAG_WINDOW_DAYS, listCancellationFlags } from "./cancellation-flags.js";

// Members who cancel 3+ requests AFTER acceptance in a rolling 30 days are listed for the admins. Nothing else happens to them.

const NOW = new Date("2026-11-27T12:00:00.000Z");
const day = (n: number) => new Date(NOW.getTime() - n * 24 * 3_600_000);
const UNIQUE = `cancel-flags-${Date.now()}`;
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];

async function newUser(label: string) {
  const [user] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-${label}-${userIds.length}`, password: "x", emailVerified: true, trustScore: 80 })
    .returning({ id: users.id });
  userIds.push(user.id);
  return user.id;
}

/** A request the canceller cancelled `daysAgo` days before NOW, from `fromStatus`, for `reason`. */
async function cancelled(ownerId: number, requesterId: number, cancelledBy: number, daysAgo: number, fromStatus = "ACCEPTED", reason = "user_requested") {
  const [item] = await db
    .insert(items)
    .values({ ownerId, name: `${UNIQUE}-item-${itemIds.length}`, description: "Flag test item", conditionRating: 4, photos: [], isLendable: true, isAvailable: true, replacementValue: 100, securityDeposit: "10.00", lendingDuration: 7, shareCoinsReward: "0", shareCoinPrice: "7.00" })
    .returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db
    .insert(itemRequests)
    .values({
      itemId: item.id, requesterId, requestType: "BORROW", status: "CANCELLED", depositMethod: "in_app",
      cancelledAt: day(daysAgo), cancelledBy, cancelledFromStatus: fromStatus, cancelReason: reason,
    })
    .returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return request.id;
}

after(async () => {
  if (requestIds.length) await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
  if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  await pool.end();
});

const mine = (flags: Awaited<ReturnType<typeof listCancellationFlags>>) => flags.filter((f) => userIds.includes(f.userId));

test("the rule is 3 cancellations after acceptance in 30 days", () => {
  assert.equal(CANCELLATION_FLAG_THRESHOLD, 3);
  assert.equal(CANCELLATION_FLAG_WINDOW_DAYS, 30);
});

test("a member with 3 post-acceptance cancellations in the window is flagged; 2 is not", async () => {
  const owner = await newUser("owner");
  const three = await newUser("three");
  const two = await newUser("two");
  for (const d of [1, 10, 29]) await cancelled(owner, three, three, d);
  for (const d of [1, 2]) await cancelled(owner, two, two, d);

  const flags = mine(await listCancellationFlags(NOW));

  assert.deepEqual(flags.map((f) => [f.userId, f.cancellations]), [[three, 3]]);
  assert.equal(flags[0].requestIds.length, 3);
  assert.equal(flags[0].lastCancelledAt, day(1).toISOString());
});

test("it is a rolling window: a cancellation 31 days ago no longer counts", async () => {
  const owner = await newUser("owner");
  const member = await newUser("member");
  for (const d of [1, 5, 31]) await cancelled(owner, member, member, d);
  assert.deepEqual(mine(await listCancellationFlags(NOW)).filter((f) => f.userId === member), []);
  // The same member a day later (the 31-day-old one aged out already; a fresh one makes three again).
  await cancelled(owner, member, member, 2);
  assert.equal(mine(await listCancellationFlags(NOW)).find((f) => f.userId === member)?.cancellations, 3);
});

test("withdrawing a pending request, a block-forced cancel, and cancels by the other person do not count", async () => {
  const owner = await newUser("owner");
  const member = await newUser("member");
  await cancelled(owner, member, member, 1, "PENDING", "withdrawn");
  await cancelled(owner, member, member, 2, "PENDING");
  await cancelled(owner, member, member, 3, "DEPOSIT_CONFIRMED", "user_blocked");
  await cancelled(owner, member, owner, 4); // the owner cancelled: counts for the owner, not for the member
  await cancelled(owner, member, member, 5);
  assert.deepEqual(mine(await listCancellationFlags(NOW)).filter((f) => f.userId === member), []);
});

test("owners are flagged too, and the busiest member is listed first", async () => {
  const owner = await newUser("owner");
  const a = await newUser("a");
  const b = await newUser("b");
  for (const d of [1, 2, 3, 4]) await cancelled(owner, a, owner, d); // the owner cancelled four times
  for (const d of [1, 2, 3]) await cancelled(owner, b, b, d);
  const flags = (await listCancellationFlags(NOW)).filter((f) => [owner, a, b].includes(f.userId));
  assert.deepEqual(flags.map((f) => [f.userId, f.cancellations]), [[owner, 4], [b, 3]]);
});
