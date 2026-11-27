-- The photos a borrower attaches to their response to a security claim (up to 5; private claim-evidence uploads of their own),
-- kept beside the owner's evidence so an admin deciding the claim sees both. Idempotent.
ALTER TABLE "security_claims" ADD COLUMN IF NOT EXISTS "borrower_evidence" jsonb NOT NULL DEFAULT '[]'::jsonb;
