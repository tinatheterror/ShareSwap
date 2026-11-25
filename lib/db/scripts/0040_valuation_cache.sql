-- The saved answer of an AI item valuation, so listing the same item again (same photos, details, condition and country) gives the same
-- maximum charge instead of a slightly different number each time. Keyed by a hash of those inputs; holds no name, email or photo, only the
-- AI's estimate of an item. Rows older than 30 days are ignored (prices move). Idempotent.
CREATE TABLE IF NOT EXISTS "valuation_cache" (
  "key" text PRIMARY KEY,
  "outcome" jsonb NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now()
);
