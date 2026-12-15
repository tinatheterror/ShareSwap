-- Paid rental extensions: the price, the charge and its outcome live on the extension request; the owner's earnings from it are their own
-- rental_payouts row (kind = 'extension'), which the automatic refund paths never touch. Idempotent.
ALTER TABLE extension_requests ADD COLUMN IF NOT EXISTS rental_amount numeric(10,2);
ALTER TABLE extension_requests ADD COLUMN IF NOT EXISTS processing_fee numeric(10,2);
ALTER TABLE extension_requests ADD COLUMN IF NOT EXISTS payment_status text;
ALTER TABLE extension_requests ADD COLUMN IF NOT EXISTS payment_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE extension_requests ADD COLUMN IF NOT EXISTS payment_intent_id text;
ALTER TABLE extension_requests ADD COLUMN IF NOT EXISTS payment_error text;
ALTER TABLE extension_requests ADD COLUMN IF NOT EXISTS charged_at timestamp;
ALTER TABLE rental_payouts ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'rental';
