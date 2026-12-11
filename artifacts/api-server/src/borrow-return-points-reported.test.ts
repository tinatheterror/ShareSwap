/**
 * The points a return reports (and the notification shows) are the points the score history records.
 * Positive awards are scaled down at higher scores (300+ gets half, 450+ a quarter), so a perfect return is +40 at a low
 * score but +20 at 300+: the notification must say +20, not the nominal +40.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, db, notifications, shareCoinsTransactions } from "@workspace/db";
import { users, items, itemRequests, reputationActivities } from "@workspace/db";
import { eq, inArray } from "drizzle-orm";
import { awardBorrowReturnPoints } from "./trust-score-service.js";

const UNIQUE = `test-points-reported-${Date.now()}`;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];

async function setup(borrowerScore: number, lenderScore: number) {
  const [borrower] = await db.insert(users).values({ username: `${UNIQUE}-b-${userIds.length}`, trustScore: borrowerScore }).returning({ id: users.id });
  const [lender] = await db.insert(users).values({ username: `${UNIQUE}-l-${userIds.length}`, trustScore: lenderScore }).returning({ id: users.id });
  userIds.push(borrower.id, lender.id);
  const [item] = await db.insert(items).values({
    ownerId: lender.id, name: `${UNIQUE}-item-${itemIds.length}`, description: "test item", conditionRating: 4, photos: [], securityDeposit: "0", lendingDuration: 7, shareCoinsReward: "0",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({ itemId: item.id, requesterId: borrower.id, requestType: "BORROW", status: "COMPLETED" }).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { borrowerId: borrower.id, lenderId: lender.id, itemId: item.id, requestId: request.id };
}

const recorded = async (userId: number, requestId: number) =>
  (await db.select().from(reputationActivities).where(eq(reputationActivities.userId, userId))).filter((r) => r.requestId === requestId);

after(async () => {
  if (requestIds.length) {
    await db.delete(reputationActivities).where(inArray(reputationActivities.requestId, requestIds));
    await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
  }
  if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
  if (userIds.length) {
    await db.delete(notifications).where(inArray(notifications.userId, userIds));
    await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
    await db.delete(users).where(inArray(users.id, userIds));
  }
  await pool.end();
});

test("below 300 a perfect return reports and records the full +40, and the lender +20", async () => {
  const f = await setup(100, 100);
  const result = await awardBorrowReturnPoints(f.borrowerId, f.lenderId, f.requestId, f.itemId, 5, 0, false);
  assert.equal(result.borrowerPoints, 40);
  assert.equal(result.lenderPoints, 20);
  assert.equal((await recorded(f.borrowerId, f.requestId))[0].points, 40);
  assert.equal((await recorded(f.lenderId, f.requestId))[0].points, 20);
});

test("at 300+ the reported points are the scaled ones the score history records (+20 borrower, +10 lender), not the nominal +40 / +20", async () => {
  const f = await setup(320, 320);
  const result = await awardBorrowReturnPoints(f.borrowerId, f.lenderId, f.requestId, f.itemId, 5, 0, false);
  assert.equal(result.activityType, "borrow_return_perfect");
  const [borrowerRow] = await recorded(f.borrowerId, f.requestId);
  const [lenderRow] = await recorded(f.lenderId, f.requestId);
  assert.equal(borrowerRow.points, 20);
  assert.equal(result.borrowerPoints, borrowerRow.points, "what the notification says is what the history says");
  assert.equal(lenderRow.points, 10);
  assert.equal(result.lenderPoints, lenderRow.points);
});

test("at 450+ a quarter is awarded and reported", async () => {
  const f = await setup(460, 460);
  const result = await awardBorrowReturnPoints(f.borrowerId, f.lenderId, f.requestId, f.itemId, 5, 0, false);
  assert.equal(result.borrowerPoints, 10);
  assert.equal(result.lenderPoints, 5);
});

test("a retry reports nothing applied", async () => {
  const f = await setup(100, 100);
  await awardBorrowReturnPoints(f.borrowerId, f.lenderId, f.requestId, f.itemId, 5, 0, false);
  const again = await awardBorrowReturnPoints(f.borrowerId, f.lenderId, f.requestId, f.itemId, 5, 0, false);
  assert.equal(again.borrowerPoints, 0);
  assert.equal(again.lenderPoints, 0);
});
