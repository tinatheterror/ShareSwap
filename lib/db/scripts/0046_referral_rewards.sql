-- Referral rewards are decided when the referred friend becomes fully Verified (ID and card), not on their first transaction.
-- referred_verified_at is when that happened; reward_outcome is what was decided ('paid', 'monthly_cap', 'blocked_same_device',
-- 'blocked_same_card', 'blocked_self'), null while the friend is not Verified yet. Referrals already paid under the old rule are
-- marked paid. Idempotent.
ALTER TABLE "referrals" ADD COLUMN IF NOT EXISTS "referred_verified_at" timestamp;
ALTER TABLE "referrals" ADD COLUMN IF NOT EXISTS "reward_outcome" text;
UPDATE "referrals" SET "reward_outcome" = 'paid', "referred_verified_at" = COALESCE("rewarded_at", "created_at")
  WHERE "is_reward_claimed" = true AND "reward_outcome" IS NULL;
