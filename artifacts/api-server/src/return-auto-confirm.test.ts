import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { and, eq, inArray } from "drizzle-orm";
import { db, depositSettlementOperations, itemRequests, items, messages, notifications, pool, requestLifecycleEvents, reputationActivities, securityClaims, shareCoinsTransactions, users } from "@workspace/db";
import { confirmApprovedReturn } from "./return-recovery-service.js";
import {
  EVENT_CONFIRMED, EVENT_REMINDER_SENT, EVENT_STARTED, RETURN_AUTO_CONFIRM_AFTER_HOURS, RETURN_AUTO_CONFIRM_CHAT, RETURN_AUTO_CONFIRM_NOTE,
  RETURN_AUTO_CONFIRM_REMINDER_AFTER_HOURS, resolveReturnAutoConfirmEnvMode, runReturnAutoConfirmSweep, type ReturnAutoConfirmDeps,
} from "./return-auto-confirm.js";
import { fakeStripe } from "./test-fixtures/fake-stripe.js";

// A return the owner never confirms: reminded 24 hours after it was marked, confirmed for them as "same condition" at 48.

const UNIQUE = `return-auto-confirm-${Date.now()}`;
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];
let ownerId: number;
let borrowerId: number;
const stripe = fakeStripe({ refundIdPrefix: "re_rac_" });
const HOUR = 3_600_000;
const NOW = new Date("2026-11-20T18:00:00.000Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

const pushes: { userId: number; title: string; type: unknown }[] = [];
const push = (async (userId: number, payload: { title: string; data?: Record<string, unknown> }) => {
  pushes.push({ userId, title: payload.title, type: payload.data?.type });
}) as never;
const deps: ReturnAutoConfirmDeps = {
  confirm: (requestId, note) => confirmApprovedReturn({ requestId, conditionRating: 5, conditionNotes: note, sameCondition: true, stripeClient: stripe.client as never }),
};
const run = (mode: "dry-run" | "live", ids: number[], d: ReturnAutoConfirmDeps = deps, now = NOW) => runReturnAutoConfirmSweep(d, mode, now, { onlyRequestIds: ids, push, log: () => {} });

async function newRequest(markedHoursAgo: number | null, overrides: Partial<typeof itemRequests.$inferInsert> = {}, itemOverrides: Partial<typeof items.$inferInsert> = {}) {
  const [item] = await db.insert(items).values({
    ownerId, name: `${UNIQUE}-item-${itemIds.length}`, description: "x", condition: "Good", conditionRating: 7, photos: [], isLendable: true, isRentable: true,
    isAvailable: false, replacementValue: 100, securityDeposit: "10.00", lendingDuration: 7, shareCoinsReward: "0", shareCoinPrice: "7.00", ...itemOverrides,
  }).returning({ id: items.id, name: items.name });
  itemIds.push(item.id);
  const [request] = await db.insert(itemRequests).values({
    itemId: item.id, requesterId: borrowerId, requestType: "BORROW", status: "RETURN_REQUESTED",
    startDate: new Date("2026-11-10T00:00:00.000Z"), endDate: new Date("2026-11-30T00:00:00.000Z"),
    returnRequestedAt: markedHoursAgo === null ? null : hoursAgo(markedHoursAgo),
    depositMethod: "in_app", depositPaymentIntentId: `pi_rac_${itemIds.length}`, depositStatus: "authorized", depositMode: "authorization", trustDepositAmount: "42.00",
    ...overrides,
  }).returning({ id: itemRequests.id });
  requestIds.push(request.id);
  return { id: request.id, itemId: item.id, itemName: item.name };
}
const load = async (id: number) => (await db.select().from(itemRequests).where(eq(itemRequests.id, id)))[0];
const events = async (id: number, type?: string) => (await db.select().from(requestLifecycleEvents).where(type ? and(eq(requestLifecycleEvents.requestId, id), eq(requestLifecycleEvents.eventType, type)) : eq(requestLifecycleEvents.requestId, id)));
const ownerNotices = async (id: number, type: string) => db.select().from(notifications).where(and(eq(notifications.requestId, id), eq(notifications.userId, ownerId), eq(notifications.type, type)));

before(async () => {
  const created = await db.insert(users).values(["owner", "borrower"].map((role) => ({
    username: `${UNIQUE}-${role}`, password: "x", emailVerified: true, trustScore: 80, reputationLevel: "Neighbour", shareCoins: "50.00",
  }))).returning({ id: users.id });
  userIds.push(...created.map((u) => u.id));
  [ownerId, borrowerId] = [created[0].id, created[1].id];
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(reputationActivities).where(inArray(reputationActivities.requestId, requestIds));
      await db.delete(depositSettlementOperations).where(inArray(depositSettlementOperations.requestId, requestIds));
      await db.delete(securityClaims).where(inArray(securityClaims.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(messages).where(inArray(messages.requestId, requestIds));
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
    await db.delete(notifications).where(inArray(notifications.userId, userIds));
    if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
    await db.delete(users).where(inArray(users.id, userIds));
  } finally {
    await pool.end();
  }
});

test("the mode switch is off unless explicitly dry-run or live, and a typo is never live", () => {
  assert.equal(resolveReturnAutoConfirmEnvMode(undefined), "off");
  assert.equal(resolveReturnAutoConfirmEnvMode(""), "off");
  assert.equal(resolveReturnAutoConfirmEnvMode("on"), "off");
  assert.equal(resolveReturnAutoConfirmEnvMode("lvie"), "off");
  assert.equal(resolveReturnAutoConfirmEnvMode("dry-run"), "dry-run");
  assert.equal(resolveReturnAutoConfirmEnvMode(" LIVE "), "live");
  assert.equal(RETURN_AUTO_CONFIRM_AFTER_HOURS, 48);
  assert.equal(RETURN_AUTO_CONFIRM_REMINDER_AFTER_HOURS, 24);
});

test("under 24 hours nothing happens; at 24 hours the owner is reminded once; the return is not confirmed yet", async () => {
  const early = await newRequest(23);
  const due = await newRequest(25);
  pushes.length = 0;
  const first = await run("live", [early.id, due.id]);
  assert.equal(first.reminded, 1);
  assert.equal(first.autoConfirmed, 0);
  assert.equal((await ownerNotices(early.id, "return_auto_confirm_reminder")).length, 0);
  const [notice] = await ownerNotices(due.id, "return_auto_confirm_reminder");
  assert.match(notice.message, /within 24 hours/);
  assert.match(notice.message, /confirmed automatically as returned in the same condition/);
  assert.deepEqual(pushes, [{ userId: ownerId, title: notice.title, type: "return_auto_confirm_reminder" }]);
  assert.equal((await load(due.id)).status, "RETURN_REQUESTED");
  // Again, even much later in the same window: not a second reminder.
  assert.equal((await run("live", [due.id], deps, new Date(NOW.getTime() + 2 * HOUR))).reminded, 0);
  assert.equal((await ownerNotices(due.id, "return_auto_confirm_reminder")).length, 1);
  assert.equal((await events(due.id, EVENT_REMINDER_SENT)).length, 1);
});

test("at 48 hours the return is confirmed as 'same condition': request complete, deposit released, history marked, owner told, item untouched", async () => {
  const { id, itemId } = await newRequest(49);
  stripe.calls.cancel.length = 0;
  pushes.length = 0;
  const result = await run("live", [id]);
  assert.equal(result.autoConfirmed, 1);
  assert.equal(result.announced, 1);

  const request = await load(id);
  assert.ok(["COMPLETED", "COMPLETED_EARLY"].includes(request.status!), request.status!);
  assert.equal(request.depositStatus, "released");
  assert.equal(request.returnConditionRating, 5, "the same-condition rating");
  assert.equal(request.returnConditionNotes, RETURN_AUTO_CONFIRM_NOTE);
  assert.equal(request.returnDisputeTriggered ?? false, false, "no dispute");
  assert.ok(stripe.calls.cancel.some((c) => c.id.startsWith("pi_rac_")), "the deposit hold was released at Stripe");

  const [item] = await db.select().from(items).where(eq(items.id, itemId));
  assert.equal(item.condition, "Good", "the listing's condition is not changed by a return");
  assert.equal(item.conditionRating, 7);

  assert.equal((await events(id, EVENT_STARTED)).length, 1);
  assert.equal((await events(id, EVENT_CONFIRMED)).length, 1, "the history says it was auto-confirmed");
  const chat = await db.select().from(messages).where(eq(messages.requestId, id));
  assert.ok(chat.some((m) => m.content === RETURN_AUTO_CONFIRM_CHAT && m.messageType === "system"));
  const [told] = await ownerNotices(id, "return_auto_confirmed");
  assert.match(told.message, /confirmed as returned in the same condition/);
  assert.match(told.message, /unchanged/);
  assert.ok(pushes.some((p) => p.userId === ownerId && p.type === "return_auto_confirmed"));

  // A second run changes and says nothing more.
  const again = await run("live", [id]);
  assert.deepEqual([again.checked, again.autoConfirmed, again.announced], [0, 0, 0]);
  assert.equal((await ownerNotices(id, "return_auto_confirmed")).length, 1);
  assert.equal((await events(id, EVENT_CONFIRMED)).length, 1);
});

test("a return first seen after 48 hours is confirmed straight away, with no late reminder", async () => {
  const { id } = await newRequest(60);
  const result = await run("live", [id]);
  assert.equal(result.autoConfirmed, 1);
  assert.equal(result.reminded, 0);
  assert.equal((await ownerNotices(id, "return_auto_confirm_reminder")).length, 0);
});

test("an in-person deposit is confirmed too, with nothing to release at Stripe", async () => {
  const { id } = await newRequest(50, { depositMethod: "in_person", depositPaymentIntentId: null, depositStatus: null, depositMode: null });
  stripe.calls.cancel.length = 0;
  assert.equal((await run("live", [id])).autoConfirmed, 1);
  assert.ok(["COMPLETED", "COMPLETED_EARLY"].includes((await load(id)).status!));
  assert.equal(stripe.calls.cancel.length, 0);
});

test("a request with an active claim, one already confirmed or not a borrow or rental, and one with no return time are left alone", async () => {
  const withClaim = await newRequest(60);
  await db.insert(securityClaims).values({ requestId: withClaim.id, ownerId, borrowerId, claimType: "damage", status: "CUSTOMER_RESPONSE_PENDING", reason: "x", evidence: ["n"], requestedAmount: "5.00" } as any);
  const swap = await newRequest(60, { requestType: "SWAP" });
  const completed = await newRequest(60, { status: "COMPLETED" });
  const noTime = await newRequest(null);
  const ids = [withClaim.id, swap.id, completed.id, noTime.id];
  const result = await run("live", ids);
  assert.deepEqual([result.checked, result.reminded, result.autoConfirmed], [0, 0, 0]);
  assert.equal((await load(withClaim.id)).status, "RETURN_REQUESTED");
  assert.equal((await load(swap.id)).status, "RETURN_REQUESTED");
  assert.equal((await load(noTime.id)).status, "RETURN_REQUESTED");
  for (const id of ids) assert.equal((await events(id)).length, 0);
});

test("a dry run reports what it would do and changes nothing", async () => {
  const toRemind = await newRequest(30);
  const toConfirm = await newRequest(55);
  pushes.length = 0;
  const result = await run("dry-run", [toRemind.id, toConfirm.id]);
  assert.deepEqual([result.wouldRemind, result.wouldConfirm, result.reminded, result.autoConfirmed], [1, 1, 0, 0]);
  assert.equal((await load(toConfirm.id)).status, "RETURN_REQUESTED");
  assert.equal((await events(toRemind.id)).length + (await events(toConfirm.id)).length, 0);
  assert.equal((await ownerNotices(toRemind.id, "return_auto_confirm_reminder")).length, 0);
  assert.equal(pushes.length, 0);
});

test("a confirmation that cannot finish yet is retried, and announced only once it has completed", async () => {
  const { id } = await newRequest(55);
  const failing: ReturnAutoConfirmDeps = { confirm: async () => ({ status: "pending", error: "Return recovery is already running" }) };
  const first = await run("live", [id], failing);
  assert.deepEqual([first.autoConfirmed, first.failed, first.announced], [0, 1, 0]);
  assert.equal((await events(id, EVENT_STARTED)).length, 1);
  assert.equal((await events(id, EVENT_CONFIRMED)).length, 0);
  assert.equal((await ownerNotices(id, "return_auto_confirmed")).length, 0);

  // Return recovery finishes it on its own; the next run still announces it, once.
  await db.update(itemRequests).set({ status: "COMPLETED" }).where(eq(itemRequests.id, id));
  const second = await run("live", [id], failing);
  assert.equal(second.announced, 1);
  assert.equal((await run("live", [id], failing)).announced, 0);
  assert.equal((await ownerNotices(id, "return_auto_confirmed")).length, 1);
  assert.equal((await events(id, EVENT_STARTED)).length, 1, "the start is claimed once");
});

test("an owner who confirms before 48 hours is not auto-confirmed again, and nothing is announced for them", async () => {
  const { id } = await newRequest(40);
  await db.update(itemRequests).set({ status: "COMPLETED" }).where(eq(itemRequests.id, id));
  const result = await run("live", [id]);
  assert.deepEqual([result.checked, result.announced], [0, 0]);
  assert.equal((await events(id)).length, 0);
});
