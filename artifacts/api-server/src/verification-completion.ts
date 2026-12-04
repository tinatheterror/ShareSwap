import { and, eq, sql } from "drizzle-orm";
import { db, notifications, reputationActivities, shareCoinsTransactions, users, verifications } from "@workspace/db";
import { cardIsUsable } from "./card-usable";
import { sendPushToUser } from "./push-notifications";
import { grantLevelUpRewards, levelUpNoticeText, trustLevelForSqlScore } from "./trust-score-service";
import { awardReferralIfVerified } from "./referrals";

// Full verification is two halves: an approved ID and a saved card. Neither half earns anything on its own. When the second one is
// done (in either order) the member gets the Verified badge, +5 ShareCoins, the Trust Score boost and their notifications, once.

export const VERIFICATION_TRUST_BOOST = 50;
export const VERIFICATION_SHARECOIN_REWARD = 5;
export const VERIFICATION_REWARD_ACTIVITY = "VERIFICATION_APPROVED";
export const VERIFICATION_REWARD_DESCRIPTION = "Profile Verification Bonus";

const LOCK_NAMESPACE = 7311;

export const VERIFIED_TITLE = "You're verified";
export const VERIFIED_MESSAGE = `You're verified! +${VERIFICATION_SHARECOIN_REWARD} ShareCoins and +${VERIFICATION_TRUST_BOOST} Trust Score.`;

export interface VerificationCompletion {
  /** Both halves are done: the badge is on. */
  verified: boolean;
  /** The reward was paid by this call. False when a half is missing, and when it was paid before (a removed and re-added card pays nothing again). */
  rewarded: boolean;
}

export async function completeVerificationIfReady(userId: number): Promise<VerificationCompletion> {
  let levelUp: { name: string; coinsReward: number } | null = null;
  const result = await db.transaction(async (tx) => {
    // Two requests finishing the second half together must not pay twice.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LOCK_NAMESPACE}, ${userId})`);

    const [user] = await tx
      .select({ card: users.stripePaymentMethodId, expMonth: users.paymentMethodExpMonth, expYear: users.paymentMethodExpYear, isVerified: users.isVerified, trustScore: users.trustScore })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const [approvedId] = await tx
      .select({ id: verifications.id })
      .from(verifications)
      .where(and(eq(verifications.userId, userId), eq(verifications.status, "approved")))
      .limit(1);
    // A card past its expiry month does not count: the badge waits for a usable one (card-usable.ts).
    if (!user || !cardIsUsable({ stripePaymentMethodId: user.card, expMonth: user.expMonth, expYear: user.expYear }) || !approvedId) return { verified: false, rewarded: false };

    if (!user.isVerified) await tx.update(users).set({ isVerified: true, verifiedAt: new Date() }).where(eq(users.id, userId));

    const [paid] = await tx
      .select({ id: reputationActivities.id })
      .from(reputationActivities)
      .where(and(eq(reputationActivities.userId, userId), eq(reputationActivities.activityType, VERIFICATION_REWARD_ACTIVITY)))
      .limit(1);
    if (paid) return { verified: true, rewarded: false };

    const oldScore = user.trustScore ?? 0;
    const score = sql<number>`LEAST(500, COALESCE(reputation_score, 0) + ${VERIFICATION_TRUST_BOOST})`;
    await tx.update(users).set({ trustScore: score, reputationLevel: trustLevelForSqlScore(score), shareCoins: sql`share_coins + ${VERIFICATION_SHARECOIN_REWARD}` }).where(eq(users.id, userId));
    await tx.insert(reputationActivities).values({
      userId, activityType: VERIFICATION_REWARD_ACTIVITY, points: VERIFICATION_TRUST_BOOST, description: "Identity verified (ID approved and card saved)",
    });
    await tx.insert(shareCoinsTransactions).values({
      userId, amount: VERIFICATION_SHARECOIN_REWARD.toString(), description: VERIFICATION_REWARD_DESCRIPTION, transactionType: "EARNED",
    });
    // Two separate notices: the verification, then the level the trust boost reached (if any).
    await tx.insert(notifications).values({ userId, type: "sharecoin_earned", title: VERIFIED_TITLE, message: VERIFIED_MESSAGE, isRead: false });
    levelUp = await grantLevelUpRewards(tx, userId, oldScore, Math.min(500, oldScore + VERIFICATION_TRUST_BOOST));
    return { verified: true, rewarded: true };
  });
  if (result.rewarded) {
    // After the commit, so a push is never sent for a reward that was rolled back. It no-ops without a token or when the member opted out.
    void sendPushToUser(userId, { title: VERIFIED_TITLE, body: VERIFIED_MESSAGE, data: { screen: "achievements" } }, "sharecoins").catch(() => {});
    const reached = levelUp as { name: string; coinsReward: number } | null;
    if (reached) void sendPushToUser(userId, { title: `Level up — ${reached.name}! 🎉`, body: levelUpNoticeText(reached.name, reached.coinsReward), data: { screen: "achievements" } }, "sharecoins").catch(() => {});
  }
  // A friend who joined with someone's referral code is paid for when they become Verified. Decided once; a failure here never undoes
  // the verification (the start-up sweep decides any referral left pending).
  if (result.verified) {
    await awardReferralIfVerified(userId).catch((error) => console.error(`[referral] could not decide the referral of user ${userId}:`, error));
  }
  return result;
}
