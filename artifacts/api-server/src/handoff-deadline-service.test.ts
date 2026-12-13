import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, inArray } from "drizzle-orm";
import {
  db,
  itemRequests,
  items,
  messages,
  notifications,
  pool,
  requestLifecycleEvents,
  shareCoinHolds,
  shareCoinsTransactions,
  users,
} from "@workspace/db";
import {
  HANDOFF_SWEEP_MAX_DEADLINE_AGE_MS,
  HANDOFF_SWEEP_REQUEST_TYPES,
  processHandoffDeadlines,
  resetHandoffSweepReportState,
  resolveHandoffSweepMode,
  runHandoffDeadlineSweep,
} from "./handoff-deadline-service.js";
// The hold mechanics are tested with holds ON; HOLDS_ENABLED is false for launch (deposit-bands.ts). The flag-off rules are tested in deposit-holds-off.test.ts.
import { setHoldsEnabledForTests } from "./deposit-bands.js";
setHoldsEnabledForTests(true);

// The handoff sweep now has one transition: an ACCEPTED request whose in-app deposit is unpaid 48 hours after acceptance is
// cancelled. A handoff is confirmed by the code alone, so there is no auto-confirm and no flagging to test.

const UNIQUE = `handoff-deadlines-${Date.now()}`;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const requestIds: number[] = [];
const itemIds: number[] = [];
const userIds: number[] = [];
let ownerId: number;
let borrowerId: number;

// Every call is scoped to the fixtures it created, so the suite never touches
// other rows in the shared development database.
const run = (ids: number[], options: Parameters<typeof processHandoffDeadlines>[0] = {}) =>
  processHandoffDeadlines({ ...options, onlyRequestIds: ids });

async function newItem(overrides: Partial<typeof items.$inferInsert> = {}) {
  const [item] = await db
    .insert(items)
    .values({
      ownerId,
      name: `${UNIQUE}-item-${itemIds.length}`,
      description: "Handoff deadline test item",
      conditionRating: 4,
      photos: [],
      isLendable: true,
      isRentable: true,
      isSwappable: true,
      isGift: true,
      isAvailable: true,
      replacementValue: 100,
      securityDeposit: "10.00",
      lendingDuration: 7,
      shareCoinsReward: "0",
      shareCoinPrice: "7.00",
      ...overrides,
    })
    .returning({ id: items.id });
  itemIds.push(item.id);
  return item.id;
}

async function newRequest(overrides: Partial<typeof itemRequests.$inferInsert> = {}) {
  const itemId = overrides.itemId ?? (await newItem());
  const [request] = await db
    .insert(itemRequests)
    .values({
      itemId,
      requesterId: borrowerId,
      requestType: "BORROW",
      status: "AWAITING_HANDOFF_CONFIRM",
      startDate: new Date("2026-10-01T00:00:00.000Z"),
      endDate: new Date("2026-10-08T00:00:00.000Z"),
      ownerConfirmedHandoff: true,
      borrowerConfirmedHandoff: false,
      handoffConfirmDeadline: new Date(Date.now() - HOUR),
      ...overrides,
    })
    .returning({ id: itemRequests.id, itemId: itemRequests.itemId });
  requestIds.push(request.id);
  return { id: request.id, itemId: request.itemId! };
}

async function coins(userId: number) {
  const [row] = await db.select({ shareCoins: users.shareCoins }).from(users).where(eq(users.id, userId));
  return Number(row.shareCoins);
}

async function snapshot(requestId: number, itemId: number) {
  const [request] = await db.select().from(itemRequests).where(eq(itemRequests.id, requestId));
  const [item] = await db.select({ isAvailable: items.isAvailable }).from(items).where(eq(items.id, itemId));
  const msgs = await db.select({ id: messages.id }).from(messages).where(eq(messages.requestId, requestId));
  const notifs = await db.select({ id: notifications.id, type: notifications.type }).from(notifications).where(eq(notifications.requestId, requestId));
  return {
    status: request.status,
    depositStatus: request.depositStatus,
    itemAvailable: item.isAvailable,
    messageCount: msgs.length,
    notificationTypes: notifs.map((n) => n.type).sort(),
    borrowerCoins: await coins(borrowerId),
    ownerCoins: await coins(ownerId),
  };
}

before(async () => {
  const [owner, borrower] = await db
    .insert(users)
    .values([
      { username: `${UNIQUE}-owner`, password: "x", emailVerified: true, shareCoins: "0.00" },
      { username: `${UNIQUE}-borrower`, password: "x", emailVerified: true, shareCoins: "50.00" },
    ])
    .returning({ id: users.id });
  ownerId = owner.id;
  borrowerId = borrower.id;
  userIds.push(owner.id, borrower.id);
});

after(async () => {
  if (requestIds.length) {
    await db.delete(messages).where(inArray(messages.requestId, requestIds));
    await db.delete(notifications).where(inArray(notifications.requestId, requestIds));
    await db.delete(requestLifecycleEvents).where(inArray(requestLifecycleEvents.requestId, requestIds));
    await db.delete(shareCoinHolds).where(inArray(shareCoinHolds.requestId, requestIds));
    await db.delete(itemRequests).where(inArray(itemRequests.id, requestIds));
  }
  if (userIds.length) await db.delete(shareCoinsTransactions).where(inArray(shareCoinsTransactions.userId, userIds));
  if (itemIds.length) await db.delete(items).where(inArray(items.id, itemIds));
  if (userIds.length) await db.delete(users).where(inArray(users.id, userIds));
  await pool.end();
});

// ── deposit timeout ───────────────────────────────────────────────────────────

const unpaid = (overrides: Partial<typeof itemRequests.$inferInsert> = {}) =>
  newRequest({
    status: "ACCEPTED",
    depositMethod: "in_app",
    acceptedAt: new Date(Date.now() - 49 * HOUR),
    ownerConfirmedHandoff: false,
    handoffConfirmDeadline: null,
    ...overrides,
  });

test("an ACCEPTED in-app request unpaid after 48h is cancelled once and the item freed", async () => {
  const itemId = await newItem({ isAvailable: false });
  const { id } = await unpaid({ itemId });

  const results = await Promise.all([run([id]), run([id])]);
  assert.equal(results.reduce((sum, r) => sum + r.depositExpiredCount, 0), 1);

  const after = await snapshot(id, itemId);
  assert.equal(after.status, "CANCELLED");
  assert.equal(after.itemAvailable, true);
  assert.equal(after.messageCount, 1);
  assert.deepEqual(after.notificationTypes, ["request_expired", "request_expired"]);
});

test("the deposit timeout only covers in-app RENT/BORROW requests older than 48h", async () => {
  const young = await unpaid({ acceptedAt: new Date(Date.now() - 47 * HOUR) });
  const inPerson = await unpaid({ depositMethod: "in_person", acceptedAt: new Date(Date.now() - 60 * HOUR) });
  const gift = await unpaid({ requestType: "GIFT", acceptedAt: new Date(Date.now() - 60 * HOUR) });
  const all = [young, inPerson, gift];
  const before = await Promise.all(all.map((r) => snapshot(r.id, r.itemId)));

  const result = await run(all.map((r) => r.id));
  assert.equal(result.depositExpiredCount, 0);
  assert.deepEqual(await Promise.all(all.map((r) => snapshot(r.id, r.itemId))), before);
});

test("a borrow whose deposit is a hold (3 days or less) is not timed out: it cannot be paid until the day before it starts", async () => {
  const now = Date.now(); // one clock reading, so the spans are exact days
  const day = (offset: number) => new Date(now + offset * DAY);
  // 3 days (a hold), accepted 5 days ago, not yet payable; and 4 days (a charge), same age: only the charge is timed out. Days are return minus start.
  const hold = await unpaid({ acceptedAt: new Date(Date.now() - 5 * DAY), startDate: day(10), endDate: day(13) });
  const charge = await unpaid({ acceptedAt: new Date(Date.now() - 5 * DAY), startDate: day(10), endDate: day(14) });
  const rental = await unpaid({ requestType: "RENT", acceptedAt: new Date(Date.now() - 5 * DAY), startDate: day(10), endDate: day(11) });
  const holdBefore = await snapshot(hold.id, hold.itemId);

  const result = await run([hold.id, charge.id, rental.id]);
  assert.equal(result.depositExpiredCount, 2, "only the charged borrow and the rental are cancelled");
  assert.deepEqual(await snapshot(hold.id, hold.itemId), holdBefore);
  assert.equal((await snapshot(hold.id, hold.itemId)).status, "ACCEPTED");
  assert.equal((await snapshot(charge.id, charge.itemId)).status, "CANCELLED");
  assert.equal((await snapshot(rental.id, rental.itemId)).status, "CANCELLED");
});

test("an awaiting-confirmation request with a passed deadline is left alone: nothing auto-confirms or flags it", async () => {
  const silent = await newRequest();
  const denied = await newRequest({ ownerConfirmedHandoff: false, ownerDeniedHandoff: true });
  const before = await Promise.all([silent, denied].map((r) => snapshot(r.id, r.itemId)));

  const result = await run([silent.id, denied.id]);
  assert.equal(result.depositExpiredCount, 0);
  assert.deepEqual(await Promise.all([silent, denied].map((r) => snapshot(r.id, r.itemId))), before);
  assert.equal(before[0].status, "AWAITING_HANDOFF_CONFIRM");
});

// ── dry run ────────────────────────────────────────────────────────────────

test("dry run reports the deposit timeout and changes nothing", async () => {
  const deposit = await unpaid();
  const before = await snapshot(deposit.id, deposit.itemId);

  const result = await run([deposit.id], { dryRun: true });
  assert.equal(result.dryRun, true);
  assert.equal(result.depositExpiredCount, 1);
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].transition, "deposit_timeout");
  assert.equal(result.candidates[0].requestId, deposit.id);
  assert.deepEqual(await snapshot(deposit.id, deposit.itemId), before);
});

// ── age cutoff ───────────────────────────────────────────────────────────────

test("the age cutoff skips deposit timeouts older than 3 days and still acts on newer ones", async () => {
  const oldDeposit = await unpaid({ acceptedAt: new Date(Date.now() - 48 * HOUR - 4 * DAY) });
  const recentDeposit = await unpaid({ acceptedAt: new Date(Date.now() - 48 * HOUR - 2 * DAY) });
  const ids = [oldDeposit.id, recentDeposit.id];
  const beforeOld = await snapshot(oldDeposit.id, oldDeposit.itemId);

  const dry = await run(ids, { dryRun: true, maxDeadlineAgeMs: HANDOFF_SWEEP_MAX_DEADLINE_AGE_MS });
  assert.deepEqual(dry.candidates.map((c) => c.requestId), [recentDeposit.id]);

  const live = await run(ids, { maxDeadlineAgeMs: HANDOFF_SWEEP_MAX_DEADLINE_AGE_MS });
  assert.equal(live.depositExpiredCount, 1);
  assert.deepEqual(await snapshot(oldDeposit.id, oldDeposit.itemId), beforeOld);
  assert.equal((await snapshot(recentDeposit.id, recentDeposit.itemId)).status, "CANCELLED");
});

test("without a cutoff (the endpoint) old deposit timeouts are still processed", async () => {
  const old = await unpaid({ acceptedAt: new Date(Date.now() - 48 * HOUR - 10 * DAY) });
  const result = await run([old.id]);
  assert.equal(result.depositExpiredCount, 1);
  assert.equal((await snapshot(old.id, old.itemId)).status, "CANCELLED");
});

// ── interval wrapper and mode ──────────────────────────────────────────────────

test("sweep mode defaults to dry-run and only an explicit 'live' applies changes", () => {
  assert.equal(resolveHandoffSweepMode(undefined), "dry-run");
  assert.equal(resolveHandoffSweepMode(""), "dry-run");
  assert.equal(resolveHandoffSweepMode("true"), "dry-run");
  assert.equal(resolveHandoffSweepMode("LIVE"), "live");
  assert.equal(resolveHandoffSweepMode(" live "), "live");
  assert.equal(resolveHandoffSweepMode("off"), "off");
});

test("the dry-run sweep logs each candidate once and changes nothing", async () => {
  resetHandoffSweepReportState();
  const { id, itemId } = await unpaid();
  const before = await snapshot(id, itemId);
  const lines: string[] = [];

  await runHandoffDeadlineSweep("dry-run", (line) => lines.push(line), { onlyRequestIds: [id] });
  await runHandoffDeadlineSweep("dry-run", (line) => lines.push(line), { onlyRequestIds: [id] });

  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`DRY-RUN would change request ${id} `));
  assert.match(lines[0], /deposit_timeout/);
  assert.deepEqual(await snapshot(id, itemId), before);
});

test("the live sweep applies the transition and logs a summary", async () => {
  const { id, itemId } = await unpaid();
  const lines: string[] = [];

  const result = await runHandoffDeadlineSweep("live", (line) => lines.push(line), { onlyRequestIds: [id] });
  assert.equal(result.depositExpiredCount, 1);
  assert.equal((await snapshot(id, itemId)).status, "CANCELLED");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /depositCancelled=1/);
});

// ── requestTypes ───────────────────────────────────────────────────────────────

test("requestTypes narrows the deposit timeout: RENT only skips BORROW, SWAP alone skips it entirely", async () => {
  const borrow = await unpaid({ requestType: "BORROW" });
  const rent = await unpaid({ requestType: "RENT" });
  const ids = [borrow.id, rent.id];

  const swapOnly = await processHandoffDeadlines({ dryRun: true, onlyRequestIds: ids, requestTypes: ["SWAP"] });
  assert.equal(swapOnly.depositExpiredCount, 0);
  const rentOnly = await processHandoffDeadlines({ dryRun: true, onlyRequestIds: ids, requestTypes: ["RENT"] });
  assert.deepEqual(rentOnly.candidates.map((c) => c.requestId), [rent.id]);
  const both = await processHandoffDeadlines({ dryRun: true, onlyRequestIds: ids, requestTypes: HANDOFF_SWEEP_REQUEST_TYPES });
  assert.deepEqual(both.candidates.map((c) => c.requestId).sort(), [...ids].sort());
  const all = await processHandoffDeadlines({ dryRun: true, onlyRequestIds: ids });
  assert.deepEqual(all.candidates.map((c) => c.requestId).sort(), [...ids].sort());
});

test("the scheduled sweeps ask for BORROW, RENT, SWAP and GIFT", () => {
  assert.deepEqual([...HANDOFF_SWEEP_REQUEST_TYPES], ["BORROW", "RENT", "SWAP", "GIFT"]);
});
