-- valuation_cache (0040) now matches the same item by what its photos look like (perceptual fingerprints), not by an exact hash of every
-- detail, and saves only the AI's answer (the catalog check, confidence line and rounding are applied again when it is used).
--   scope         hash of the item's category, condition, country and the AI settings (see item-valuation.ts, valuationCacheScope)
--   image_signatures  one short fingerprint per photo (22 hex characters each; not the pictures)
--   answer        the AI's answer (brand, model, range, confidence) and whether web search was used
-- Rows saved under the old rules cannot be matched by the new ones, so they are removed. Idempotent.
ALTER TABLE "valuation_cache" ADD COLUMN IF NOT EXISTS "scope" text;
ALTER TABLE "valuation_cache" ADD COLUMN IF NOT EXISTS "image_signatures" text[];
ALTER TABLE "valuation_cache" ADD COLUMN IF NOT EXISTS "answer" jsonb;
DELETE FROM "valuation_cache" WHERE "scope" IS NULL OR "image_signatures" IS NULL OR "answer" IS NULL;
ALTER TABLE "valuation_cache" ALTER COLUMN "scope" SET NOT NULL;
ALTER TABLE "valuation_cache" ALTER COLUMN "image_signatures" SET NOT NULL;
ALTER TABLE "valuation_cache" ALTER COLUMN "answer" SET NOT NULL;
ALTER TABLE "valuation_cache" DROP COLUMN IF EXISTS "outcome";
CREATE INDEX IF NOT EXISTS "valuation_cache_scope_idx" ON "valuation_cache" ("scope", "created_at");
