import assert from "node:assert/strict";
import { after, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, notifications, pool, users } from "@workspace/db";
import { notifyReturnDisputeResolved } from "./dispute-resolved-notice.js";

const UNIQUE = `dispute-resolved-notice-${Date.now()}`;
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await pool.end();
  }
});

async function fixture(itemName: string) {
  const [owner, borrower] = await db.insert(users).values(["owner", "borrower"].map((role) => ({ username: `${UNIQUE}-${role}-${userIds.length}`, password: "x", emailVerified: true }))).returning({ id: users.id });
  userIds.push(owner.id, borrower.id);
  const [item] = await db.insert(items).values({
    ownerId: owner.id, name: itemName, description: "Dispute notice test", conditionRating: 4, photos: [], isLendable: true, isAvailable: true,
    replacementValue: 100, securityDeposit: "10.00", lendingDuration: 7, shareCoinsReward: "0", shareCoinPrice: "7.00",
  }).returning({ id: items.id });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: borrower.id, requestType: "BORROW", status: "DISPUTED",
    startDate: new Date("2026-10-05T00:00:00.000Z"), endDate: new Date("2026-10-08T00:00:00.000Z"), depositMethod: "in_app",
  }).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { ownerId: owner.id, borrowerId: borrower.id, itemId: item.id, requestId: request.id };
}

test("a resolved return dispute notifies both people and pushes both with the same words, once each (Requests)", async () => {
  const f = await fixture("Folding table with a very long name");
  const sent: { userId: number; title: string; body: string; category?: string; data?: Record<string, unknown> }[] = [];
  const push = (async (userId: number, payload: { title: string; body: string; data?: Record<string, unknown> }, category?: string) => {
    sent.push({ userId, title: payload.title, body: payload.body, category, data: payload.data });
  }) as never;

  await notifyReturnDisputeResolved({ borrowerId: f.borrowerId, ownerId: f.ownerId, itemId: f.itemId, itemName: "Folding table with a very long name", requestId: f.requestId }, push);

  const rows = await db.select().from(notifications).where(and(eq(notifications.requestId, f.requestId), eq(notifications.type, "dispute_resolved")));
  assert.equal(rows.length, 2);
  const forBorrower = rows.find((r) => r.userId === f.borrowerId)!;
  const forOwner = rows.find((r) => r.userId === f.ownerId)!;
  assert.equal(forBorrower.message, `"Folding table with a…" return reviewed. No claim was upheld; you were not charged.`);
  assert.equal(forOwner.message, `"Folding table with a…" return reviewed. No claim was upheld; the borrower's hold was released.`);

  assert.equal(sent.length, 2);
  for (const [userId, other, row] of [[f.borrowerId, f.ownerId, forBorrower], [f.ownerId, f.borrowerId, forOwner]] as const) {
    const pushed = sent.find((p) => p.userId === userId)!;
    assert.deepEqual([pushed.title, pushed.body, pushed.category], ["Dispute Resolved", row.message, "requests"]);
    assert.equal(pushed.data?.chatUserId, other);
    assert.equal(pushed.data?.requestId, f.requestId);
  }
});

test("a push that fails never undoes the notification", async () => {
  const f = await fixture("Tent");
  const push = (async () => { throw new Error("Expo is down"); }) as never;
  await notifyReturnDisputeResolved({ borrowerId: f.borrowerId, ownerId: f.ownerId, itemId: f.itemId, itemName: "Tent", requestId: f.requestId }, push);
  assert.equal((await db.select().from(notifications).where(and(eq(notifications.requestId, f.requestId), eq(notifications.type, "dispute_resolved")))).length, 2);
});
