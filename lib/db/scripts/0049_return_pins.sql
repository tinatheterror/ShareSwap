-- Return PIN: one row per borrow or rental handed over while RETURN_PIN was on. It lives in its own table, not on item_requests,
-- so the PIN can never travel with a request row sent to the borrower. Idempotent.
CREATE TABLE IF NOT EXISTS return_pins (
  request_id        integer     PRIMARY KEY REFERENCES item_requests(id) ON DELETE CASCADE,
  pin               text        NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  wrong_since_lock  integer     NOT NULL DEFAULT 0,
  wrong_total       integer     NOT NULL DEFAULT 0,
  locked_until      timestamptz,
  support_locked_at timestamptz,
  entered_at        timestamptz,
  refund_due_at     timestamptz
);
CREATE INDEX IF NOT EXISTS return_pins_refund_due_idx ON return_pins (refund_due_at) WHERE entered_at IS NOT NULL AND refund_due_at IS NOT NULL;
