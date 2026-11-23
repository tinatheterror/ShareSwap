-- Non-return recovery: the maximum non-return liability a borrower acknowledged, their off-session consent, the claim's
-- additional (above-deposit) charge state, and a minimal borrowing restriction on users. Idempotent.
ALTER TABLE "item_requests" ADD COLUMN IF NOT EXISTS "max_liability_amount" numeric(10, 2);
ALTER TABLE "item_requests" ADD COLUMN IF NOT EXISTS "replacement_value_acknowledged_at" timestamp with time zone;
ALTER TABLE "item_requests" ADD COLUMN IF NOT EXISTS "off_session_consent_at" timestamp with time zone;
ALTER TABLE "security_claims" ADD COLUMN IF NOT EXISTS "additional_amount" numeric(10, 2);
ALTER TABLE "security_claims" ADD COLUMN IF NOT EXISTS "additional_charge_status" text;
ALTER TABLE "security_claims" ADD COLUMN IF NOT EXISTS "additional_charge_attempts" integer DEFAULT 0 NOT NULL;
ALTER TABLE "security_claims" ADD COLUMN IF NOT EXISTS "additional_charge_next_attempt_at" timestamp with time zone;
ALTER TABLE "security_claims" ADD COLUMN IF NOT EXISTS "additional_charge_error" text;
ALTER TABLE "security_claims" ADD COLUMN IF NOT EXISTS "additional_payment_intent_id" text;
ALTER TABLE "security_claims" ADD COLUMN IF NOT EXISTS "additional_charged_at" timestamp with time zone;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "borrowing_restricted_at" timestamp with time zone;
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "borrowing_restricted_reason" text;
