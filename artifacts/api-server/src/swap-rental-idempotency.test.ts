/**
 * Integration tests: awardSwapCompletionPoints and awardRentalCompletionPoints
 * idempotency guards.
 *
 * Verifies that calling swap/rental completion trust scoring twice for the same
 * requestId only records one reputation_activities row per participant and only
 * adjusts the trust score once — for both sequential retries and genuinely
 * concurrent calls.
 *
 * Two layers of protection are exercised:
 *   1. Application-level SELECT guard in awardSwapCompletionPoints /
 *      awardRentalCompletionPoints.
 *   2. DB-level unique index on (user_id, request_id, activity_type), which
 *      is the last line of defence against multi-server races where both calls
 *      pass the SELECT check before either commits.
 *
 * Mirrors the pattern established in borrow-return-idempotency.test.ts.
 * Uses the real Postgres database.
 */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool, db, notifications, shareCoinsTransactions } from "@workspace/db";
import { users, items, itemRequests, reputationActivities } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import {
  awardSwapCompletionPoints,
  awardRentalCompletionPoints,
  awardTrustPoints,
  applySeriousOverduePenalty,
  TRUST_POINTS,
  trustLevelForScore,
} from "./trust-score-service.js";

// ── Test fixtures ─────────────────────────────────────────────────────────────

let user1Id: number;
let user2Id: number;
let concurrentScoreUserId: number;
let concurrentAwardRequestIds: number[] = [];
let item1Id: number;
let item2Id: number;

/** Score snapshots captured just before each sequential-first-call test. */
let swapScoreBefore: Record<number, number> = {};
let rentalScoreBefore: Record<number, number> = {};

/** Swap sequential-retry test request. */
let swapRequestId: number;
/** Swap concurrent-call test request. */
let swapConcurrentRequestId: number;
/** Swap DB-barrier test request (awardTrustPoints called directly). */
let swapBarrierRequestId: number;

/** Rental sequential-retry test request. */
let rentalRequestId: number;
/** Rental concurrent-call test request. */
let rentalConcurrentRequestId: number;
/** Rental DB-barrier test request (awardTrustPoints called directly). */
let rentalBarrierRequestId: number;

/**
 * Partial-failure recovery requests — simulate a previous attempt where only
 * the first participant's award committed before the process died.
 */
let swapPartialRequestId: number;
let rentalPartialRequestId: number;

const UNIQUE = `test-swap-rental-idempotency-${Date.now()}`;

// ── Lifecycle ─────────────────────────────────────────────────────────────────

before(async () => {
  // Insert minimal test users
  const [u1] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-user1`, trustScore: 100 })
    .returning({ id: users.id });

  const [u2] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-user2`, trustScore: 100 })
    .returning({ id: users.id });

  user1Id = u1.id;
  user2Id = u2.id;
  const [scoreUser] = await db
    .insert(users)
    .values({ username: `${UNIQUE}-score-user`, trustScore: 290 })
    .returning({ id: users.id });
  concurrentScoreUserId = scoreUser.id;

  // Two items — one owned by each user for the swap scenario
  const [i1] = await db
    .insert(items)
    .values({
      ownerId: user1Id,
      name: `${UNIQUE}-item1`,
      description: "test item 1",
      conditionRating: 4,
      photos: [],
      securityDeposit: "0",
      lendingDuration: 7,
      shareCoinsReward: "0",
    })
    .returning({ id: items.id });

  const [i2] = await db
    .insert(items)
    .values({
      ownerId: user2Id,
      name: `${UNIQUE}-item2`,
      description: "test item 2",
      conditionRating: 4,
      photos: [],
      securityDeposit: "0",
      lendingDuration: 7,
      shareCoinsReward: "0",
    })
    .returning({ id: items.id });

  item1Id = i1.id;
  item2Id = i2.id;

  // Helper to insert a request
  const insertReq = (requestType: string) =>
    db
      .insert(itemRequests)
      .values({
        itemId: item1Id,
        requesterId: user2Id,
        requestType,
        status: "COMPLETED",
      })
      .returning({ id: itemRequests.id });

  const [sp] = await insertReq("SWAP");
  swapPartialRequestId = sp.id;

  const [rp] = await insertReq("RENT");
  rentalPartialRequestId = rp.id;

  const [sr] = await insertReq("SWAP");
  swapRequestId = sr.id;

  const [scr] = await insertReq("SWAP");
  swapConcurrentRequestId = scr.id;

  const [sbr] = await insertReq("SWAP");
  swapBarrierRequestId = sbr.id;

  const [rr] = await insertReq("RENT");
  rentalRequestId = rr.id;

  const [rcr] = await insertReq("RENT");
  rentalConcurrentRequestId = rcr.id;

  const [rbr] = await insertReq("RENT");
  rentalBarrierRequestId = rbr.id;
  for (let i = 0; i < 2; i++) {
    const [request] = await insertReq("SWAP");
    concurrentAwardRequestIds.push(request.id);
  }
});

after(async () => {
  const allRequestIds = [
    swapPartialRequestId,
    rentalPartialRequestId,
    swapRequestId,
    swapConcurrentRequestId,
    swapBarrierRequestId,
    rentalRequestId,
    rentalConcurrentRequestId,
    rentalBarrierRequestId,
    ...concurrentAwardRequestIds,
  ];

  for (const rid of allRequestIds) {
    await db
      .delete(reputationActivities)
      .where(eq(reputationActivities.requestId, rid));
    await db
      .delete(itemRequests)
      .where(eq(itemRequests.id, rid));
  }

  await db.delete(items).where(eq(items.id, item1Id));
  await db.delete(items).where(eq(items.id, item2Id));
  await db.delete(notifications).where(eq(notifications.userId, user1Id));
  await db.delete(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, user1Id));
  await db.delete(notifications).where(eq(notifications.userId, user2Id));
  await db.delete(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, user2Id));
  await db.delete(notifications).where(eq(notifications.userId, concurrentScoreUserId));
  await db.delete(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, concurrentScoreUserId));
  await db.delete(users).where(eq(users.id, user1Id));
  await db.delete(users).where(eq(users.id, user2Id));
  await db.delete(users).where(eq(users.id, concurrentScoreUserId));

  await pool.end();
});

// ── Independent score changes to one account ─────────────────────────────────

test("simultaneous independent awards scale from the latest score and persist the matching level", async () => {
  const [first, second, retry] = await Promise.all([
    awardTrustPoints(concurrentScoreUserId, "swap_completed", 40, {
      requestId: concurrentAwardRequestIds[0],
    }),
    awardTrustPoints(concurrentScoreUserId, "swap_completed", 40, {
      requestId: concurrentAwardRequestIds[1],
    }),
    awardTrustPoints(concurrentScoreUserId, "swap_completed", 40, {
      requestId: concurrentAwardRequestIds[0],
    }),
  ]);
  assert.deepEqual(
    [first.pointsAwarded, second.pointsAwarded, retry.pointsAwarded].sort((a, b) => a - b),
    [0, 20, 40],
  );

  const [saved] = await db.select({
    score: users.trustScore,
    level: users.reputationLevel,
  }).from(users).where(eq(users.id, concurrentScoreUserId));
  assert.equal(saved.score, 350);
  assert.equal(saved.level, trustLevelForScore(350));

  const rows = await db.select().from(reputationActivities).where(and(
    eq(reputationActivities.userId, concurrentScoreUserId),
    eq(reputationActivities.activityType, "swap_completed"),
  ));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(row => row.points).sort((a, b) => a - b), [20, 40]);
});

test("simultaneous award and penalty retain both changes and lower the saved level", async () => {
  await db.update(users).set({
    trustScore: 155,
    reputationLevel: trustLevelForScore(155),
  }).where(eq(users.id, concurrentScoreUserId));

  await Promise.all([
    awardTrustPoints(concurrentScoreUserId, "gifting_completed", 40, {
      requestId: concurrentAwardRequestIds[0],
    }),
    awardTrustPoints(concurrentScoreUserId, "fraud_abuse", -60, {
      requestId: concurrentAwardRequestIds[1],
    }),
  ]);
  const [saved] = await db.select({
    score: users.trustScore,
    level: users.reputationLevel,
  }).from(users).where(eq(users.id, concurrentScoreUserId));
  assert.equal(saved.score, 135);
  assert.equal(saved.level, trustLevelForScore(135));
  const rows = await db.select().from(reputationActivities).where(and(
    eq(reputationActivities.userId, concurrentScoreUserId),
    eq(reputationActivities.activityType, "fraud_abuse"),
  ));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].points, -60);
});

// ── SWAP — Sequential-retry tests ─────────────────────────────────────────────

const LOCKING_SELECT = /^\s*select\b[\s\S]*\bfor update\b/i;

for (const { initialScore, expectedAwards } of [
  { initialScore: 155, expectedAwards: [40] },
  { initialScore: 310, expectedAwards: [20, 40] },
  { initialScore: 460, expectedAwards: [10, 20] },
]) {
  test(`serious-overdue penalty racing an independent award retains both changes from score ${initialScore}`, async () => {
    const [borrower] = await db.insert(users).values({
      username: `${UNIQUE}-overdue-${initialScore}`,
      trustScore: initialScore,
      reputationLevel: trustLevelForScore(initialScore),
    }).returning({ id: users.id });
    const requestIds: number[] = [];
    const blocker = await pool.connect();
    let changes: Promise<{ pointsAwarded: number }>[] = [];
    try {
      for (const [requestType, status] of [
        ["BORROW", "IN_PROGRESS"],
        ["SWAP", "COMPLETED"],
      ]) {
        const [request] = await db.insert(itemRequests).values({
          itemId: item1Id,
          requesterId: borrower.id,
          requestType,
          status,
        }).returning({ id: itemRequests.id });
        requestIds.push(request.id);
      }

      // Hold the borrower row until both real transactions contend for it.
      // Unlike a timing-only Promise.all test, this also detects a regression
      // to an unlocked score read followed by a stale UPDATE.
      await blocker.query("BEGIN");
      const { rows: [{ pid }] } = await blocker.query("SELECT pg_backend_pid() AS pid");
      await blocker.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [borrower.id]);
      changes = [
        applySeriousOverduePenalty(borrower.id, user1Id, requestIds[0], item1Id, 16),
        awardTrustPoints(borrower.id, "swap_completed", 40, {
          requestId: requestIds[1],
          itemId: item1Id,
          counterpartyId: user1Id,
        }),
      ];
      // Observe rejections immediately, even if the contention assertion fails.
      const settledChanges = Promise.allSettled(changes);
      const deadline = Date.now() + 5_000;
      let waitingQueries: string[] = [];
      do {
        // PostgreSQL caches activity snapshots inside this blocker transaction.
        await blocker.query("SELECT pg_stat_clear_snapshot()");
        const { rows } = await blocker.query(
          `WITH RECURSIVE blocked AS (
            SELECT pid, query FROM pg_stat_activity
            WHERE $1::int = ANY(pg_blocking_pids(pid))
            UNION
            SELECT activity.pid, activity.query FROM pg_stat_activity activity
            JOIN blocked ON blocked.pid = ANY(pg_blocking_pids(activity.pid))
          ) SELECT query FROM blocked`,
          [pid],
        );
        waitingQueries = rows.map(row => row.query);
        // The query text comes from the activity snapshot, but pg_blocking_pids() is read live in the same
        // statement, so a backend that has just moved on from a non-locking lookup to its FOR UPDATE can be
        // reported blocked with the lookup's text. Sample again until the statements settle: a path that
        // really blocks on a stale UPDATE never matches, and still fails at the deadline below.
        if (waitingQueries.length === 2 && waitingQueries.every(query => LOCKING_SELECT.test(query))) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      } while (Date.now() < deadline);

      assert.equal(waitingQueries.length, 2, "both scoring transactions must contend for the borrower row");
      for (const query of waitingQueries) {
        assert.match(query, LOCKING_SELECT,
          "each path must lock before reading the score, not block on a stale UPDATE");
      }
      await blocker.query("COMMIT");
      const results = await settledChanges;
      for (const result of results) {
        if (result.status === "rejected") throw result.reason;
      }
      const [penalty, award] = await Promise.all(changes);
      assert.equal(penalty.pointsAwarded, -60, "serious-overdue penalties are never scaled");
      assert.ok(expectedAwards.includes(award.pointsAwarded),
        `award must use the serialized score; got ${award.pointsAwarded}`);
      const expectedScore = initialScore - 60 + award.pointsAwarded;

      const [saved] = await db.select({
        score: users.trustScore,
        level: users.reputationLevel,
      }).from(users).where(eq(users.id, borrower.id));
      assert.equal(saved.score, expectedScore, "neither score change may be overwritten");
      assert.equal(saved.level, trustLevelForScore(expectedScore));
      if (initialScore === 155 || initialScore === 310) {
        assert.notEqual(saved.level, trustLevelForScore(initialScore),
          "the saved level must reflect the downward tier crossing");
      }

      const rows = await db.select().from(reputationActivities)
        .where(eq(reputationActivities.userId, borrower.id));
      assert.equal(rows.length, 2, "exactly one activity per outcome");
      assert.deepEqual(rows.map(row => ({
        type: row.activityType,
        points: row.points,
        requestId: row.requestId,
        itemId: row.itemId,
      })).sort((a, b) => a.type.localeCompare(b.type)), [
        { type: "borrow_overdue_serious", points: -60, requestId: requestIds[0], itemId: item1Id },
        { type: "swap_completed", points: award.pointsAwarded, requestId: requestIds[1], itemId: item1Id },
      ]);
      assert.equal(initialScore + rows.reduce((sum, row) => sum + row.points, 0), saved.score);
    } finally {
      // Release blocked writers before awaiting them or deleting their fixtures.
      await blocker.query("ROLLBACK");
      blocker.release();
      await Promise.allSettled(changes);
      await db.delete(reputationActivities).where(eq(reputationActivities.userId, borrower.id));
      for (const requestId of requestIds) {
        await db.delete(itemRequests).where(eq(itemRequests.id, requestId));
      }
      await db.delete(users).where(eq(users.id, borrower.id));
    }
  });
}

test("first call to awardSwapCompletionPoints records exactly one swap_completed activity per user", async () => {
  // Capture scores before any swap award so later tests can assert the delta.
  for (const userId of [user1Id, user2Id]) {
    const [snap] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));
    swapScoreBefore[userId] = snap.trustScore ?? 0;
  }

  await awardSwapCompletionPoints(user1Id, user2Id, swapRequestId, item1Id, item2Id);

  for (const userId of [user1Id, user2Id]) {
    const rows = await db
      .select()
      .from(reputationActivities)
      .where(
        and(
          eq(reputationActivities.userId, userId),
          eq(reputationActivities.requestId, swapRequestId),
          eq(reputationActivities.activityType, "swap_completed"),
        ),
      );

    assert.equal(
      rows.length,
      1,
      `user ${userId} should have exactly one swap_completed activity after first call`,
    );
  }
});

test("second call to awardSwapCompletionPoints (retry) does NOT add another activity row", async () => {
  await awardSwapCompletionPoints(user1Id, user2Id, swapRequestId, item1Id, item2Id);

  for (const userId of [user1Id, user2Id]) {
    const rows = await db
      .select()
      .from(reputationActivities)
      .where(
        and(
          eq(reputationActivities.userId, userId),
          eq(reputationActivities.requestId, swapRequestId),
          eq(reputationActivities.activityType, "swap_completed"),
        ),
      );

    assert.equal(
      rows.length,
      1,
      `user ${userId} should still have exactly one swap_completed activity after duplicate call`,
    );
  }
});

test("trust score after duplicate swap call equals score after exactly one call", async () => {
  for (const userId of [user1Id, user2Id]) {
    const [user] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));

    const delta = (user.trustScore ?? 0) - swapScoreBefore[userId];
    // swap_completed awards +20 (no scaling below score 300).
    assert.equal(
      delta,
      TRUST_POINTS.MAJOR.SWAP_COMPLETED, // +20
      `user ${userId} score delta should be exactly +20 (one swap award), not ${delta}`,
    );
  }
});

// ── SWAP — Concurrent calls ───────────────────────────────────────────────────

test("two simultaneous calls to awardSwapCompletionPoints apply points exactly once", async () => {
  const snapshots: Record<number, number> = {};
  for (const userId of [user1Id, user2Id]) {
    const [snap] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));
    snapshots[userId] = snap.trustScore ?? 0;
  }

  await Promise.all([
    awardSwapCompletionPoints(user1Id, user2Id, swapConcurrentRequestId, item1Id, item2Id),
    awardSwapCompletionPoints(user1Id, user2Id, swapConcurrentRequestId, item1Id, item2Id),
  ]);

  for (const userId of [user1Id, user2Id]) {
    const rows = await db
      .select()
      .from(reputationActivities)
      .where(
        and(
          eq(reputationActivities.userId, userId),
          eq(reputationActivities.requestId, swapConcurrentRequestId),
          eq(reputationActivities.activityType, "swap_completed"),
        ),
      );

    assert.equal(
      rows.length,
      1,
      `user ${userId}: expected exactly 1 swap_completed row after concurrent calls, got ${rows.length}`,
    );

    const [after] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));

    const delta = (after.trustScore ?? 0) - snapshots[userId];
    assert.equal(
      delta,
      TRUST_POINTS.MAJOR.SWAP_COMPLETED, // +20
      `user ${userId}: score should have changed by exactly +20 (one award), but changed by ${delta}`,
    );
  }
});

// ── SWAP — DB-constraint barrier ──────────────────────────────────────────────
//
// Bypasses the application-level SELECT guard by calling awardTrustPoints
// directly, reproducing the worst-case multi-server race.

test("DB unique constraint prevents double swap_completed insert when both concurrent calls bypass the SELECT guard", async () => {
  const snapshots: Record<number, number> = {};
  for (const userId of [user1Id, user2Id]) {
    const [snap] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));
    snapshots[userId] = snap.trustScore ?? 0;
  }

  const points = TRUST_POINTS.MAJOR.SWAP_COMPLETED;
  const activityType = "swap_completed" as const;
  const metadata = { requestId: swapBarrierRequestId, swapItems: [item1Id, item2Id] };

  await Promise.all([
    awardTrustPoints(user1Id, activityType, points, { ...metadata, counterpartyId: user2Id }),
    awardTrustPoints(user1Id, activityType, points, { ...metadata, counterpartyId: user2Id }),
  ]);

  const rows = await db
    .select()
    .from(reputationActivities)
    .where(
      and(
        eq(reputationActivities.userId, user1Id),
        eq(reputationActivities.requestId, swapBarrierRequestId),
        eq(reputationActivities.activityType, activityType),
      ),
    );

  assert.equal(
    rows.length,
    1,
    `DB unique index should prevent double swap_completed insert; got ${rows.length} rows`,
  );

  const [after] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user1Id));

  const delta = (after.trustScore ?? 0) - snapshots[user1Id];
  assert.equal(
    delta,
    points, // +20
    `score should have changed by exactly +20 (one award), but changed by ${delta}`,
  );
});

// ── RENTAL — Sequential-retry tests ──────────────────────────────────────────

test("first call to awardRentalCompletionPoints records exactly one rental_dispute_free activity per user", async () => {
  // Capture scores before any rental award so later tests can assert the delta.
  for (const userId of [user1Id, user2Id]) {
    const [snap] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));
    rentalScoreBefore[userId] = snap.trustScore ?? 0;
  }

  await awardRentalCompletionPoints(user1Id, user2Id, rentalRequestId, item1Id, false);

  for (const userId of [user1Id, user2Id]) {
    const rows = await db
      .select()
      .from(reputationActivities)
      .where(
        and(
          eq(reputationActivities.userId, userId),
          eq(reputationActivities.requestId, rentalRequestId),
          eq(reputationActivities.activityType, "rental_dispute_free"),
        ),
      );

    assert.equal(
      rows.length,
      1,
      `user ${userId} should have exactly one rental_dispute_free activity after first call`,
    );
  }
});

test("second call to awardRentalCompletionPoints (retry) does NOT add another activity row", async () => {
  await awardRentalCompletionPoints(user1Id, user2Id, rentalRequestId, item1Id, false);

  for (const userId of [user1Id, user2Id]) {
    const rows = await db
      .select()
      .from(reputationActivities)
      .where(
        and(
          eq(reputationActivities.userId, userId),
          eq(reputationActivities.requestId, rentalRequestId),
          eq(reputationActivities.activityType, "rental_dispute_free"),
        ),
      );

    assert.equal(
      rows.length,
      1,
      `user ${userId} should still have exactly one rental_dispute_free activity after duplicate call`,
    );
  }
});

test("trust score after duplicate rental call equals score after exactly one call", async () => {
  for (const userId of [user1Id, user2Id]) {
    const [user] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));

    const delta = (user.trustScore ?? 0) - rentalScoreBefore[userId];
    // rental_dispute_free awards +20 (no scaling below score 300).
    assert.equal(
      delta,
      TRUST_POINTS.MICRO.RENTAL_DISPUTE_FREE, // +20
      `user ${userId} score delta should be exactly +20 (one rental award), not ${delta}`,
    );
  }
});

// ── RENTAL — Concurrent calls ─────────────────────────────────────────────────

test("two simultaneous calls to awardRentalCompletionPoints apply points exactly once", async () => {
  const snapshots: Record<number, number> = {};
  for (const userId of [user1Id, user2Id]) {
    const [snap] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));
    snapshots[userId] = snap.trustScore ?? 0;
  }

  await Promise.all([
    awardRentalCompletionPoints(user1Id, user2Id, rentalConcurrentRequestId, item1Id, false),
    awardRentalCompletionPoints(user1Id, user2Id, rentalConcurrentRequestId, item1Id, false),
  ]);

  for (const userId of [user1Id, user2Id]) {
    const rows = await db
      .select()
      .from(reputationActivities)
      .where(
        and(
          eq(reputationActivities.userId, userId),
          eq(reputationActivities.requestId, rentalConcurrentRequestId),
          eq(reputationActivities.activityType, "rental_dispute_free"),
        ),
      );

    assert.equal(
      rows.length,
      1,
      `user ${userId}: expected exactly 1 rental_dispute_free row after concurrent calls, got ${rows.length}`,
    );

    const [after] = await db
      .select({ trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId));

    const delta = (after.trustScore ?? 0) - snapshots[userId];
    assert.equal(
      delta,
      TRUST_POINTS.MICRO.RENTAL_DISPUTE_FREE, // +20
      `user ${userId}: score should have changed by exactly +20 (one award), but changed by ${delta}`,
    );
  }
});

// ── RENTAL — DB-constraint barrier ────────────────────────────────────────────
//
// Bypasses the application-level SELECT guard by calling awardTrustPoints
// directly, reproducing the worst-case multi-server race.

test("DB unique constraint prevents double rental_dispute_free insert when both concurrent calls bypass the SELECT guard", async () => {
  const [snap] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user1Id));

  const scoreBefore = snap.trustScore ?? 0;

  const points = TRUST_POINTS.MICRO.RENTAL_DISPUTE_FREE; // +20
  const activityType = "rental_dispute_free" as const;
  const metadata = { requestId: rentalBarrierRequestId, itemId: item1Id };

  await Promise.all([
    awardTrustPoints(user1Id, activityType, points, { ...metadata, counterpartyId: user2Id }),
    awardTrustPoints(user1Id, activityType, points, { ...metadata, counterpartyId: user2Id }),
  ]);

  const rows = await db
    .select()
    .from(reputationActivities)
    .where(
      and(
        eq(reputationActivities.userId, user1Id),
        eq(reputationActivities.requestId, rentalBarrierRequestId),
        eq(reputationActivities.activityType, activityType),
      ),
    );

  assert.equal(
    rows.length,
    1,
    `DB unique index should prevent double rental_dispute_free insert; got ${rows.length} rows`,
  );

  const [after] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user1Id));

  const delta = (after.trustScore ?? 0) - scoreBefore;
  assert.equal(
    delta,
    points, // +20
    `score should have changed by exactly +20 (one award), but changed by ${delta}`,
  );
});

// ── Partial-failure recovery tests ────────────────────────────────────────────
//
// These tests simulate a scenario where a previous call succeeded for one
// participant but the process died before awarding the other. The guard must
// award only the missing participant on retry, without double-awarding the
// one that already has their row.

test("swap retry after partial failure: only the missing participant gets awarded", async () => {
  // Simulate: user1's award committed on a prior attempt, user2's never ran.
  await awardTrustPoints(user1Id, "swap_completed", TRUST_POINTS.MAJOR.SWAP_COMPLETED, {
    requestId: swapPartialRequestId,
    swapItems: [item1Id, item2Id],
    counterpartyId: user2Id,
  });

  const [snap1Before] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user1Id));
  const [snap2Before] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user2Id));

  const score1Before = snap1Before.trustScore ?? 0;
  const score2Before = snap2Before.trustScore ?? 0;

  // Retry the full completion — should award user2 but skip user1.
  await awardSwapCompletionPoints(user1Id, user2Id, swapPartialRequestId, item1Id, item2Id);

  // user1 should have exactly one swap_completed row (not two).
  const rows1 = await db
    .select()
    .from(reputationActivities)
    .where(
      and(
        eq(reputationActivities.userId, user1Id),
        eq(reputationActivities.requestId, swapPartialRequestId),
        eq(reputationActivities.activityType, "swap_completed"),
      ),
    );
  assert.equal(rows1.length, 1, "user1 should still have exactly one swap_completed row after retry");

  // user2 should now have exactly one swap_completed row.
  const rows2 = await db
    .select()
    .from(reputationActivities)
    .where(
      and(
        eq(reputationActivities.userId, user2Id),
        eq(reputationActivities.requestId, swapPartialRequestId),
        eq(reputationActivities.activityType, "swap_completed"),
      ),
    );
  assert.equal(rows2.length, 1, "user2 should have exactly one swap_completed row after retry");

  // user1's score must not have changed (already awarded).
  const [snap1After] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user1Id));
  assert.equal(
    snap1After.trustScore,
    score1Before,
    `user1 score must be unchanged on retry (no double-award), but changed by ${(snap1After.trustScore ?? 0) - score1Before}`,
  );

  // user2's score must have increased by exactly +20.
  const [snap2After] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user2Id));
  const delta2 = (snap2After.trustScore ?? 0) - score2Before;
  assert.equal(
    delta2,
    TRUST_POINTS.MAJOR.SWAP_COMPLETED, // +20
    `user2 score delta should be exactly +20 (one award on retry), but was ${delta2}`,
  );
});

test("rental retry after partial failure: only the missing participant gets awarded", async () => {
  // Simulate: renter's award committed on a prior attempt, owner's never ran.
  await awardTrustPoints(user1Id, "rental_dispute_free", TRUST_POINTS.MICRO.RENTAL_DISPUTE_FREE, {
    requestId: rentalPartialRequestId,
    itemId: item1Id,
    counterpartyId: user2Id,
  });

  const [snapRenterBefore] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user1Id));
  const [snapOwnerBefore] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user2Id));

  const scoreRenterBefore = snapRenterBefore.trustScore ?? 0;
  const scoreOwnerBefore = snapOwnerBefore.trustScore ?? 0;

  // Retry the full completion — should award owner but skip renter.
  await awardRentalCompletionPoints(user1Id, user2Id, rentalPartialRequestId, item1Id, false);

  // Renter should have exactly one rental_dispute_free row (not two).
  const rowsRenter = await db
    .select()
    .from(reputationActivities)
    .where(
      and(
        eq(reputationActivities.userId, user1Id),
        eq(reputationActivities.requestId, rentalPartialRequestId),
        eq(reputationActivities.activityType, "rental_dispute_free"),
      ),
    );
  assert.equal(rowsRenter.length, 1, "renter should still have exactly one rental_dispute_free row after retry");

  // Owner should now have exactly one rental_dispute_free row.
  const rowsOwner = await db
    .select()
    .from(reputationActivities)
    .where(
      and(
        eq(reputationActivities.userId, user2Id),
        eq(reputationActivities.requestId, rentalPartialRequestId),
        eq(reputationActivities.activityType, "rental_dispute_free"),
      ),
    );
  assert.equal(rowsOwner.length, 1, "owner should have exactly one rental_dispute_free row after retry");

  // Renter's score must not have changed (already awarded).
  const [snapRenterAfter] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user1Id));
  assert.equal(
    snapRenterAfter.trustScore,
    scoreRenterBefore,
    `renter score must be unchanged on retry (no double-award), but changed by ${(snapRenterAfter.trustScore ?? 0) - scoreRenterBefore}`,
  );

  // Owner's score must have increased by exactly +20.
  const [snapOwnerAfter] = await db
    .select({ trustScore: users.trustScore })
    .from(users)
    .where(eq(users.id, user2Id));
  const deltaOwner = (snapOwnerAfter.trustScore ?? 0) - scoreOwnerBefore;
  assert.equal(
    deltaOwner,
    TRUST_POINTS.MICRO.RENTAL_DISPUTE_FREE, // +20
    `owner score delta should be exactly +20 (one award on retry), but was ${deltaOwner}`,
  );
});
