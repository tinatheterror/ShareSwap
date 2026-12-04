import { after, test } from "node:test";
import assert from "node:assert/strict";
import { db, notifications, pool, reputationActivities, shareCoinsTransactions, users } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import {
  awardTrustPoints,
  trustLevelForScore,
  trustLevelForSqlScore,
} from "./trust-score-service.js";

after(async () => {
  await pool.end();
});

test("trust levels follow their score thresholds", () => {
  for (const [score, level] of [
    [0, "Newcomer"],
    [49, "Newcomer"],
    [50, "Neighbour"],
    [149, "Neighbour"],
    [150, "Trusted Member"],
    [292, "Trusted Member"],
    [299, "Trusted Member"],
    [300, "Community Pillar"],
    [499, "Community Pillar"],
    [500, "ShareSwap Champion"],
  ] as const) {
    assert.equal(trustLevelForScore(score), level);
  }
});

test("penalties and awards update the stored level with the score", async () => {
  const [user] = await db.insert(users).values({
    username: `trust-level-test-${Date.now()}`,
    trustScore: 302,
    reputationLevel: "Community Pillar",
  }).returning({ id: users.id });

  const readTrust = async () => {
    const [row] = await db.select({
      score: users.trustScore,
      level: users.reputationLevel,
    }).from(users).where(eq(users.id, user.id));
    return row;
  };

  try {
    await awardTrustPoints(user.id, "item_not_returned", -10);
    assert.deepEqual(await readTrust(), { score: 292, level: "Trusted Member" });

    await awardTrustPoints(user.id, "gifting_completed", 10);
    assert.deepEqual(await readTrust(), { score: 302, level: "Community Pillar" });
    // Reaching a level through any award pays the bonus and sends the notices, once per level.
    const levelUpState = async () => {
      const [u] = await db.select({ coins: users.shareCoins }).from(users).where(eq(users.id, user.id));
      const notes = await db.select({ type: notifications.type }).from(notifications).where(eq(notifications.userId, user.id));
      return { coins: Number(u.coins), types: notes.map((n) => n.type).sort() };
    };
    assert.deepEqual(await levelUpState(), { coins: 5, types: ["level_up", "sharecoin_earned"] });

    await awardTrustPoints(user.id, "fraud_abuse", -500);
    assert.deepEqual(await readTrust(), { score: 0, level: "Newcomer" });

    const raisedScore = sql<number>`LEAST(500, reputation_score + 500)`;
    await db.update(users).set({
      trustScore: raisedScore,
      reputationLevel: trustLevelForSqlScore(raisedScore),
    }).where(eq(users.id, user.id));
    assert.deepEqual(await readTrust(), { score: 500, level: "ShareSwap Champion" });

    // Falling and climbing back over the same line pays nothing a second time.
    await awardTrustPoints(user.id, "item_not_returned", -10);
    await awardTrustPoints(user.id, "gifting_completed", 10);
    assert.deepEqual(await levelUpState(), { coins: 5, types: ["level_up", "sharecoin_earned"] });
  } finally {
    await db.delete(notifications).where(eq(notifications.userId, user.id));
    await db.delete(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, user.id));
    await db.delete(reputationActivities).where(eq(reputationActivities.userId, user.id));
    await db.delete(users).where(eq(users.id, user.id));
  }
});
test("one award that crosses several levels pays each level once and sends one combined notice", async () => {
  const [user] = await db.insert(users).values({ username: `trust-multi-level-${Date.now()}`, trustScore: 40, reputationLevel: "Newcomer" }).returning({ id: users.id });
  try {
    await awardTrustPoints(user.id, "borrow_return_perfect" as any, 120);
    const [row] = await db.select({ coins: users.shareCoins, score: users.trustScore }).from(users).where(eq(users.id, user.id));
    assert.equal(row.score, 160);
    assert.equal(Number(row.coins), 10, "Neighbour and Trusted Member");
    const bonuses = await db.select({ d: shareCoinsTransactions.description }).from(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, user.id));
    assert.deepEqual(bonuses.map((b) => b.d).sort(), ["Level Up Bonus — Neighbour", "Level Up Bonus — Trusted Member"]);
    const notes = await db.select({ type: notifications.type, title: notifications.title }).from(notifications).where(eq(notifications.userId, user.id));
    assert.deepEqual(notes.map((n) => n.type).sort(), ["level_up", "sharecoin_earned"]);
    assert.ok(notes.some((n) => n.title === "Level up — Trusted Member! 🎉"));
  } finally {
    await db.delete(notifications).where(eq(notifications.userId, user.id));
    await db.delete(shareCoinsTransactions).where(eq(shareCoinsTransactions.userId, user.id));
    await db.delete(reputationActivities).where(eq(reputationActivities.userId, user.id));
    await db.delete(users).where(eq(users.id, user.id));
  }
});
