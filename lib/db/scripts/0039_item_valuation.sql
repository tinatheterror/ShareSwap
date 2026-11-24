-- Item valuation: the AI replacement value (the maximum charge for borrow and rent) and how it was reached, with its currency.
--   items.valuation_source    'ai' | 'fallback' (null for an item with no value)
--   items.valuation_currency  currency of replacement_value, security_deposit and dollars_price (existing rows: CAD)
--   items.valuation           jsonb: what the AI said, the automatic re-estimate count, or a pending borrow/rent waiting for the AI
--   item_requests.max_liability_currency  currency of max_liability_amount (existing rows: CAD)
-- The old per-feature AI consents are replaced by the single "ai_listings" consent. Idempotent.
ALTER TABLE "items" ADD COLUMN IF NOT EXISTS "valuation" jsonb;
ALTER TABLE "items" ADD COLUMN IF NOT EXISTS "valuation_source" text;
ALTER TABLE "items" ADD COLUMN IF NOT EXISTS "valuation_currency" text NOT NULL DEFAULT 'CAD';
ALTER TABLE "item_requests" ADD COLUMN IF NOT EXISTS "max_liability_currency" text NOT NULL DEFAULT 'CAD';
DELETE FROM "ai_consents" WHERE "feature" IN ('item_valuation', 'smartscan', 'listing_autofill');
