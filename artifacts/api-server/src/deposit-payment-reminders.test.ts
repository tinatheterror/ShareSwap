import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { inArray } from "drizzle-orm";
import { db, itemRequests, items, notifications, pool, requestLifecycleEvents, users } from "@workspace/db";
import { DEPOSIT_PAYMENT_TIMEOUT_MS } from "./handoff-deadline-service.js";
import { depositPaymentReminderCopy, dueDepositReminderStage, sendDepositPaymentReminders } from "./deposit-payment-reminders.js";
import { setHoldsEnabledForTests } from "./deposit-bands.js";

// An unpaid in-app borrow or rental that is still ACCEPTED is cancelled 48 hours after acceptance. The requester is reminded once at 24 hours
// before that and once at 6 hours before, by push ("requests") and in the notifications list; both open the request's chat (they carry its id).

const unique = `deposit-payment-reminders-${Date.now()}`;
const HOUR = 3_600_000;
let ownerId: number, borrowerId: number, itemId: number, itemName: string;
const requestIds: number[] = [];

async function seed(fields: Partial<typeof itemRequests.$inferInsert> & { acceptedHoursAgo: number }) {
  const { acceptedHoursAgo, ...rest } = fields;
  const [r] = await db.insert(itemRequests).values({
    itemId, requesterId: borrowerId, requestType: "BORROW", status: "ACCEPTED", depositMethod: "in_app",
    acceptedAt: new Date(Date.now() - acceptedHoursAgo * HOUR),
    startDate: new Date(Date.now() + 5 * 24 * HOUR), endDate: new Date(Date.now() + 8 * 24 * HOUR),
    ...rest,
  } as typeof itemRequests.$inferInsert).returning({ id: itemRequests.id });
  requestIds.push(r.id);
  return r.id;
}

function recorder() {
  const sent: { userId: number; payload: any; category: string }[] = [];
  const push = (async (userId: number, payload: any, category: string) => { sent.push({ userId, payload, category }); }) as any;
  return { sent, push };
}
const run = (ids: number[], push: any, now = new Date()) => sendDepositPaymentReminders(now, { onlyRequestIds: ids, push });
const noticesFor = async (requestId: number) => (await db.select().from(notifications)).filter((n) => n.requestId === requestId);

before(async () => {
  const created = await db.insert(users).values(["owner", "borrower"].map((n) => ({ username: `${unique}-${n}`, emailVerified: true }))).returning({ id: users.id });
  [ownerId, borrowerId] = created.map((u) => u.id);
  itemName = `${unique}-item`;
  const [item] = await db.insert(items).values({
    ownerId, name: itemName, description: "reminder test", conditionRating: 4, photos: [], isAvailable: true, isLendable: true,
    replacementValue: 100, shareCoinsReward: "0", shareCoinPrice: "0",
  }).returning({ id: items.id });
  itemId = item.id;
});

after(async () => {
  try {
    if (requestIds.length) {
      await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
      await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
      await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
    }
    await db.delete(items).where(inArray(items.id, [itemId]));
    await db.delete(users).where(inArray(users.id, [ownerId, borrowerId]));
  } finally {
    await pool.end();
  }
});

test("which reminder is due: none until 24 hours before the cancellation, the 24-hour one, then the 6-hour one, none after", () => {
  const accepted = new Date("2026-12-01T12:00:00.000Z");
  const at = (hours: number) => new Date(accepted.getTime() + hours * HOUR);
  assert.equal(DEPOSIT_PAYMENT_TIMEOUT_MS, 48 * HOUR);
  assert.equal(dueDepositReminderStage(accepted, at(0)), null);
  assert.equal(dueDepositReminderStage(accepted, at(23.9)), null);
  assert.equal(dueDepositReminderStage(accepted, at(24)), "24h");
  assert.equal(dueDepositReminderStage(accepted, at(41.9)), "24h");
  assert.equal(dueDepositReminderStage(accepted, at(42)), "6h");
  assert.equal(dueDepositReminderStage(accepted, at(47.9)), "6h");
  assert.equal(dueDepositReminderStage(accepted, at(48)), null, "at the cancellation time there is nothing left to remind");
  assert.equal(dueDepositReminderStage(accepted, at(60)), null);
});

test("the wording", () => {
  assert.equal(depositPaymentReminderCopy("24h", "Dior sneakers").message, "Reminder: pay your deposit for Dior sneakers within 24 hours or the request will expire.");
  assert.equal(depositPaymentReminderCopy("6h", "Dior sneakers").message, "Last chance: your request for Dior sneakers expires in 6 hours. Pay your deposit to keep it.");
});

test("24 hours before: the borrower is pushed (requests category) and notified once, with the request id so a tap opens its chat; the owner is not told", async () => {
  const id = await seed({ acceptedHoursAgo: 25 });
  const { sent, push } = recorder();
  assert.equal(await run([id], push), 1);
  assert.equal(await run([id], push), 0, "claimed once");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].userId, borrowerId);
  assert.equal(sent[0].category, "requests");
  assert.equal(sent[0].payload.body, `Reminder: pay your deposit for ${itemName.slice(0, 30)}${itemName.length > 30 ? "…" : ""} within 24 hours or the request will expire.`);
  assert.equal(sent[0].payload.data.requestId, id);
  const rows = await noticesFor(id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].userId, borrowerId);
  assert.equal(rows[0].requestId, id);
  assert.equal(rows[0].isRead, false);
  assert.equal(rows.filter((n) => n.userId === ownerId).length, 0);
});

test("6 hours before: the last-chance reminder, once; and a request that got the 24-hour one gets this one too (two in all, each once)", async () => {
  const id = await seed({ acceptedHoursAgo: 25 });
  const { sent, push } = recorder();
  assert.equal(await run([id], push), 1);
  const later = new Date(Date.now() + 18 * HOUR); // 43 hours after acceptance
  assert.equal(await run([id], push, later), 1);
  assert.equal(await run([id], push, later), 0);
  assert.equal(await run([id], push, new Date(later.getTime() + HOUR)), 0, "still once");
  assert.equal(sent.length, 2);
  assert.match(sent[0].payload.body, /within 24 hours/);
  assert.match(sent[1].payload.body, /^Last chance: your request for .* expires in 6 hours\. Pay your deposit to keep it\.$/);
  assert.equal((await noticesFor(id)).length, 2);
});

test("a stage that was missed is not sent late: 43 hours in gets only the 6-hour reminder, never the 24-hour one", async () => {
  const id = await seed({ acceptedHoursAgo: 43 });
  const { sent, push } = recorder();
  assert.equal(await run([id], push), 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].payload.body, /^Last chance/);
});

test("a rental gets the same reminders", async () => {
  const id = await seed({ acceptedHoursAgo: 26, requestType: "RENT" });
  const { sent, push } = recorder();
  assert.equal(await run([id], push), 1);
  assert.match(sent[0].payload.body, /^Reminder: pay your deposit for /);
});

test("nobody is reminded when it is too early, once the deposit is paid, once cancelled or past the cancellation, or for a deposit handled in person", async () => {
  const early = await seed({ acceptedHoursAgo: 10 });
  const paid = await seed({ acceptedHoursAgo: 30, depositPaymentIntentId: "pi_test_not_real" });
  const confirmed = await seed({ acceptedHoursAgo: 30, status: "DEPOSIT_CONFIRMED" });
  const cancelled = await seed({ acceptedHoursAgo: 30, status: "CANCELLED" });
  const expired = await seed({ acceptedHoursAgo: 49 });
  const inPerson = await seed({ acceptedHoursAgo: 30, depositMethod: "in_person" });
  const gift = await seed({ acceptedHoursAgo: 30, requestType: "GIFT" });
  const ids = [early, paid, confirmed, cancelled, expired, inPerson, gift];
  const { sent, push } = recorder();
  assert.equal(await run(ids, push), 0);
  assert.equal(sent.length, 0);
  for (const id of ids) assert.equal((await noticesFor(id)).length, 0, `request ${id}`);
});

test("paying between the two reminders stops the second one", async () => {
  const id = await seed({ acceptedHoursAgo: 25 });
  const { sent, push } = recorder();
  assert.equal(await run([id], push), 1);
  await db.update(itemRequests).set({ depositPaymentIntentId: "pi_test_paid_later", status: "DEPOSIT_CONFIRMED" }).where(inArray(itemRequests.id, [id]));
  assert.equal(await run([id], push, new Date(Date.now() + 18 * HOUR)), 0);
  assert.equal(sent.length, 1);
});

test("with holds back on, a borrow whose deposit is a hold (not timed out, payable only the day before) is not reminded", async () => {
  const id = await seed({ acceptedHoursAgo: 30, startDate: new Date(Date.now() + 5 * 24 * HOUR), endDate: new Date(Date.now() + 7 * 24 * HOUR) });
  setHoldsEnabledForTests(true);
  try {
    const { sent, push } = recorder();
    assert.equal(await run([id], push), 0);
    assert.equal(sent.length, 0);
  } finally {
    setHoldsEnabledForTests(null);
  }
  const { sent, push } = recorder();
  assert.equal(await run([id], push), 1, "with holds off it is a charged borrow like any other");
  assert.equal(sent.length, 1);
});

test("the server's timer and the scheduled script running at the same moment send each reminder once", async () => {
  const id = await seed({ acceptedHoursAgo: 25 });
  const { sent, push } = recorder();
  const runs = await Promise.all([run([id], push), run([id], push), run([id], push)]);
  assert.equal(runs.reduce((a, b) => a + b, 0), 1);
  assert.equal(sent.length, 1);
  assert.equal((await noticesFor(id)).length, 1);
});

test("a request that was never reminded and is already past its cancellation time gets nothing when the job first runs", async () => {
  const id = await seed({ acceptedHoursAgo: 60 });
  const { sent, push } = recorder();
  assert.equal(await run([id], push), 0);
  assert.equal(sent.length, 0);
});

test("a database failure is thrown, so the run is recorded as failed instead of looking like nothing to do", async () => {
  const failing = { select: () => { throw new Error("db down"); } };
  const original = (db as any).select;
  (db as any).select = failing.select;
  try {
    await assert.rejects(sendDepositPaymentReminders(new Date(), { onlyRequestIds: [1], push: (async () => {}) as any }), /db down/);
  } finally {
    (db as any).select = original;
  }
});

test("the scheduled script runs the four message jobs as often as the API server's timers do", async () => {
  const script = await import("./scripts/run-scheduled-jobs.js");
  const { DEPOSIT_OPEN_EVERY_MS } = await import("./deposit-open-reminders.js");
  const { CLAIM_RESPONSE_REMINDER_EVERY_MS } = await import("./claim-response-reminders.js");
  const { EXTENSION_EXPIRY_INTERVAL_MS } = await import("./rental-extensions.js");
  const { DEPOSIT_PAYMENT_REMINDER_EVERY_MS } = await import("./deposit-payment-reminders.js");
  assert.equal(script.DEPOSIT_PAYMENT_REMINDER_STEP_EVERY_MS, DEPOSIT_PAYMENT_REMINDER_EVERY_MS);
  assert.equal(script.DEPOSIT_OPEN_STEP_EVERY_MS, DEPOSIT_OPEN_EVERY_MS);
  assert.equal(script.CLAIM_RESPONSE_REMINDER_STEP_EVERY_MS, CLAIM_RESPONSE_REMINDER_EVERY_MS);
  assert.equal(script.EXTENSION_EXPIRY_STEP_EVERY_MS, EXTENSION_EXPIRY_INTERVAL_MS);
});
