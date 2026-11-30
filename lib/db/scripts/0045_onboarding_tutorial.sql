-- When a member finished or skipped the first-run tour. One flag on the account, so the web and the mobile app agree; null means they have
-- not seen it yet (or asked to take it again). Idempotent.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "onboarding_tutorial_completed_at" timestamp;
