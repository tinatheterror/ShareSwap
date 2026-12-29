import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { db, itemRequests, items, notifications, pool, requestLifecycleEvents, securityClaims, users } from "@workspace/db";
import {
  CLAIM_RESPONSE_REMINDER_HOURS, claimOpenedPushCopy, claimResponseReminderKey, pushClaimOpenedToBorrower, sendClaimResponseReminders,
} from "./claim-response-reminders.js";

const UNIQUE = `claim-reminders-${Date.now()}`;
const HOUR = 3_600_000;
const NOW = new Date("2026-11-20T18:00:00.000Z");
const inHours = (h: number) => new Date(NOW.getTime() + h * HOUR);
const userIds: number[] = [];
const itemIds: number[] = [];
const requestIds: number[] = [];
const claimIds: number[] = [];
let ownerId: number;
let borrowerId: number;

const pushes: { userId: number; title: string; body: string; data?: Record<string, unknown>; category?: string }[] = [];
const push = (async (userId: number, payload: { title: string; body: string; data?: Record<string, unknown> }, category?: string) => {
  pushes.push({ userId, title: payload.title, body: payload.body, data: payload.data, category });
}) as never;

async function newClaim(deadlineInHours: number | null, over: Partial<typeof securityClaims.$inferInsert> = {}) {
  const [item] = await db.insert(items).values({ ownerId, name: `${UNIQUE}-item-${itemIds.length}`, description: "x", conditionRating: 5, photos: [], shareCoinsReward: "0" }).returning({ id: items.id, name: items.name });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({ itemId: item.id, requesterId: borrowerId, requestType: "BORROW", status: "RETURN_REQUESTED" }).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  const [claim] = await db.insert(securityClaims).values({
    requestId: request.id, ownerId, borrowerId, claimType: "damage", reason: "Cracked", evidence: ["note"], requestedAmount: "10.00", status: "CUSTOMER_RESPONSE_PENDING",
    responseDeadlineAt: deadlineInHours === null ? null : inHours(deadlineInHours), ...over,
  } as any).returning({ id: securityClaims.id });
  claimIds.push(claim.id);
  return { claimId: claim.id, requestId: request.id, itemId: item.id, itemName: item.name };
}
const reminders = (claimId: number) => db.select().from(requestLifecycleEvents).where(eq(requestLifecycleEvents.idempotencyKey, claimResponseReminderKey(claimId)));
const borrowerNotices = (requestId: number) => db.select().from(notifications).where(and(eq(notifications.requestId, requestId), eq(notifications.userId, borrowerId), eq(notifications.type, "security_claim_response_reminder")));

before(async () => {
  const created = await db.insert(users).values(["owner", "borrower"].map((role) => ({ username: `${UNIQUE}-${role}`, password: "x", emailVerified: true }))).returning({ id: users.id });
  userIds.push(...created.map((u) => u.id));
  [ownerId, borrowerId] = [created[0].id, created[1].id];
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await pool.end();
  }
});

test("when a claim is opened the borrower is pushed with a link to the request, the item and the hours they have", async () => {
  const { claimId, requestId, itemName } = await newClaim(72, { createdAt: NOW } as any);
  pushes.length = 0;
  assert.equal(await pushClaimOpenedToBorrower(claimId, push), true);
  assert.equal(pushes.length, 1);
  const sent = pushes[0];
  assert.equal(sent.userId, borrowerId, "the borrower, not the owner");
  assert.equal(sent.category, "requests");
  assert.deepEqual(sent.data, { requestId, claimId, type: "security_claim_opened" });
  assert.match(sent.body, new RegExp(itemName.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(sent.body, /72 hours to respond/);
  assert.match(sent.body, /up to 5 photos/);
  assert.equal(claimOpenedPushCopy("Tent", 72).type, "security_claim_opened");
  assert.equal(await pushClaimOpenedToBorrower(999_999_999, push), false, "a claim that does not exist pushes nothing");
  assert.equal(pushes.length, 1);
});

test("the borrower is reminded once, when 24 hours or less are left to respond", async () => {
  assert.equal(CLAIM_RESPONSE_REMINDER_HOURS, 24);
  const tooEarly = await newClaim(30);
  const due = await newClaim(20);
  const justInside = await newClaim(24);
  pushes.length = 0;
  const ids = [tooEarly.claimId, due.claimId, justInside.claimId];
  assert.equal(await sendClaimResponseReminders(NOW, { onlyClaimIds: ids, push }), 2);
  assert.equal((await reminders(tooEarly.claimId)).length, 0);
  assert.equal((await reminders(due.claimId)).length, 1);
  assert.deepEqual(pushes.map((p) => [p.userId, p.data?.type, p.data?.claimId]).sort(), [[borrowerId, "security_claim_response_reminder", due.claimId], [borrowerId, "security_claim_response_reminder", justInside.claimId]].sort());
  const [notice] = await borrowerNotices(due.requestId);
  assert.match(notice.message, /until .* to respond to the claim/);
  assert.match(notice.title, /24 hours left/);
  // Seven hours later the first claim (30 hours out) has come inside 24 hours and is reminded; the other two are not reminded twice.
  assert.equal(await sendClaimResponseReminders(inHours(7), { onlyClaimIds: ids, push }), 1, "only the claim that has just come inside 24 hours");
  assert.equal((await reminders(due.claimId)).length, 1);
  assert.equal((await borrowerNotices(due.requestId)).length, 1);
  assert.equal((await reminders(tooEarly.claimId)).length, 1);
});

test("no reminder for a claim whose deadline has passed, that was already answered, decided, or has no deadline", async () => {
  const passed = await newClaim(-1);
  const answered = await newClaim(10, { status: "UNDER_REVIEW" } as any);
  const decided = await newClaim(10, { status: "REJECTED" } as any);
  const open = await newClaim(null);
  pushes.length = 0;
  const ids = [passed.claimId, answered.claimId, decided.claimId, open.claimId];
  assert.equal(await sendClaimResponseReminders(NOW, { onlyClaimIds: ids, push }), 0);
  assert.equal(pushes.length, 0);
  for (const id of ids) assert.equal((await reminders(id)).length, 0);
});

test("two runs at the same moment (the server's timer and the script) remind the borrower once", async () => {
  const due = await newClaim(10);
  pushes.length = 0;
  const runs = await Promise.all([
    sendClaimResponseReminders(NOW, { onlyClaimIds: [due.claimId], push }),
    sendClaimResponseReminders(NOW, { onlyClaimIds: [due.claimId], push }),
  ]);
  assert.equal(runs[0] + runs[1], 1);
  assert.equal(pushes.length, 1);
  assert.equal((await borrowerNotices(due.requestId)).length, 1);
});
