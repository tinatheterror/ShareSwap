-- Problem reports: a person reports a problem with a swap handoff or a borrow/rental pickup or return. One OPEN dispute per request and
-- stage (partial unique index); each of the two people adds one statement (reason + details), each statement up to 5 private photos.
-- transaction_condition_photos holds the optional "before" photos taken at pickup. Gifts have no dispute flow (the type check refuses them).
-- Idempotent.
CREATE TABLE IF NOT EXISTS disputes (
  id               serial PRIMARY KEY,
  transaction_id   integer NOT NULL CONSTRAINT disputes_transaction_id_item_requests_id_fk REFERENCES item_requests(id) ON DELETE CASCADE,
  transaction_type text NOT NULL,
  stage            text NOT NULL,
  opened_by        integer NOT NULL CONSTRAINT disputes_opened_by_users_id_fk REFERENCES users(id),
  status           text NOT NULL DEFAULT 'open',
  created_at       timestamp NOT NULL DEFAULT now(),
  resolved_at      timestamp,
  CONSTRAINT disputes_transaction_type_check CHECK (transaction_type IN ('swap', 'borrow', 'rent')),
  CONSTRAINT disputes_stage_check CHECK ((transaction_type = 'swap' AND stage = 'handoff') OR (transaction_type IN ('borrow', 'rent') AND stage IN ('pickup', 'return'))),
  CONSTRAINT disputes_status_check CHECK (status IN ('open', 'resolved'))
);
CREATE UNIQUE INDEX IF NOT EXISTS disputes_open_transaction_stage_uidx ON disputes (transaction_id, stage) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS disputes_transaction_idx ON disputes (transaction_id);

CREATE TABLE IF NOT EXISTS dispute_statements (
  id         serial PRIMARY KEY,
  dispute_id integer NOT NULL CONSTRAINT dispute_statements_dispute_id_disputes_id_fk REFERENCES disputes(id) ON DELETE CASCADE,
  user_id    integer NOT NULL CONSTRAINT dispute_statements_user_id_users_id_fk REFERENCES users(id),
  reason     text NOT NULL,
  details    text NOT NULL,
  created_at timestamp NOT NULL DEFAULT now(),
  CONSTRAINT dispute_statements_reason_check CHECK (reason IN ('no_show', 'not_as_described', 'damaged', 'wrong_item', 'other', 'not_returned', 'returned_late', 'returned_damaged', 'wrong_item_returned', 'payment_issue', 'deposit_dispute'))
);
CREATE UNIQUE INDEX IF NOT EXISTS dispute_statements_dispute_user_uidx ON dispute_statements (dispute_id, user_id);

CREATE TABLE IF NOT EXISTS dispute_photos (
  id           serial PRIMARY KEY,
  statement_id integer NOT NULL CONSTRAINT dispute_photos_statement_id_dispute_statements_id_fk REFERENCES dispute_statements(id) ON DELETE CASCADE,
  url          text NOT NULL,
  created_at   timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dispute_photos_statement_idx ON dispute_photos (statement_id);

CREATE TABLE IF NOT EXISTS transaction_condition_photos (
  id             serial PRIMARY KEY,
  transaction_id integer NOT NULL CONSTRAINT transaction_condition_photos_transaction_id_item_requests_id_fk REFERENCES item_requests(id) ON DELETE CASCADE,
  user_id        integer NOT NULL CONSTRAINT transaction_condition_photos_user_id_users_id_fk REFERENCES users(id),
  url            text NOT NULL,
  created_at     timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS transaction_condition_photos_transaction_idx ON transaction_condition_photos (transaction_id);
