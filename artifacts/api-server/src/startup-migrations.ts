import { assertNotJobsOnly } from "@workspace/db/jobs-only";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { pool } from "@workspace/db";
import { rederiveVerifiedConditionRatings } from "./condition-rating-repair";
import { ACTIVE_ITEM_REQUEST_STATUSES } from "./item-active-requests";
import { ACTIVE_CLAIM_STATUSES } from "./security-claims-service";

const migrationRelativePaths = [
  "lib/db/scripts/0002_deposit_renewal_columns.sql",
  "lib/db/scripts/0003_hybrid_security_deposit.sql",
  "lib/db/scripts/0004_overdue_claim_settlement.sql",
  "lib/db/scripts/0005_unique_review_submission.sql",
  "lib/db/scripts/0006_unique_user_achievements.sql",
  "lib/db/scripts/0007_deposit_capture_columns.sql",
];

async function findMigrationPath(migrationRelativePath: string) {
  const candidates = [
    path.resolve(process.cwd(), migrationRelativePath),
    path.resolve(process.cwd(), "../..", migrationRelativePath),
  ];
  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next known workspace/package working directory.
    }
  }
  throw new Error(`Required startup migration not found: ${migrationRelativePath}`);
}

// Bookkeeping for scripts/run-scheduled-jobs.ts: when each job last ran (so slow jobs
// can be gated inside a once-a-minute cron), how many runs were skipped because the
// advisory lock was held, and small per-job state such as already-reported dry-run lines.
export const RATE_LIMIT_STORE_SQL = `
  CREATE TABLE IF NOT EXISTS rate_limit_store (
    key        TEXT        NOT NULL,
    hits       INTEGER     NOT NULL DEFAULT 0,
    reset_time TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (key)
  )
`;

export const SCHEDULED_JOB_RUNS_SQL = `
CREATE TABLE IF NOT EXISTS scheduled_job_runs (
  job_name         TEXT        PRIMARY KEY,
  last_started_at  TIMESTAMPTZ,
  last_success_at  TIMESTAMPTZ,
  last_status      TEXT,
  last_error       TEXT,
  run_count        BIGINT      NOT NULL DEFAULT 0,
  skipped_count    BIGINT      NOT NULL DEFAULT 0,
  last_skipped_at  TIMESTAMPTZ,
  state            JSONB       NOT NULL DEFAULT '{}'::jsonb
)`;

// Kill switches (see job-switches.ts): config only. A job with no row has no switch and uses its
// environment default, so nothing is seeded. last-run bookkeeping stays in scheduled_job_runs.
//   mode               'live' | 'dry-run' | 'off'
//   max_cutoff_age_ms  optional; used by the request-expiry-on-read job only
//   updated_by, note   required (non-blank) on a 'live' row, so a live switch always says who set it and why;
//                      off and dry-run rows may leave them empty. job-switches.ts checks the same rule on read.
export const JOB_SWITCHES_ATTRIBUTION_CONSTRAINT = "job_switches_live_needs_attribution";
export const JOB_SWITCHES_ATTRIBUTION_CHECK = `mode <> 'live' OR (coalesce(updated_by ~ '\\S', false) AND coalesce(note ~ '\\S', false))`;

export const JOB_SWITCHES_SQL = `
CREATE TABLE IF NOT EXISTS job_switches (
  job_name          TEXT        PRIMARY KEY,
  mode              TEXT        NOT NULL CHECK (mode IN ('live', 'dry-run', 'off')),
  max_cutoff_age_ms BIGINT      CHECK (max_cutoff_age_ms IS NULL OR max_cutoff_age_ms > 0),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by        TEXT,
  note              TEXT,
  CONSTRAINT ${JOB_SWITCHES_ATTRIBUTION_CONSTRAINT} CHECK (${JOB_SWITCHES_ATTRIBUTION_CHECK})
)`;

/** Runs one idempotent CREATE TABLE IF NOT EXISTS, tolerating the race between two processes doing it at once. */
export async function createTableIfMissing(sql: string) {
  assertNotJobsOnly("create a table");
  try {
    await pool.query(sql);
  } catch (err) {
    // Two processes creating it at once: 42P07 duplicate_table, 23505 on pg_type's unique index, or 42710 duplicate_object
    // (the table's row type already exists).
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "23505" && code !== "42710") throw err;
  }
}

/** Idempotent; also called by the job script so it never depends on the API having restarted. */
export async function ensureScheduledJobRunsTable() {
  await createTableIfMissing(SCHEDULED_JOB_RUNS_SQL);
}

/** Idempotent and safe to run from several processes at once, like ensureScheduledJobRunsTable. */
export async function ensureJobSwitchesTable() {
  await createTableIfMissing(JOB_SWITCHES_SQL);
}

export type AttributionConstraintResult = "present" | "added" | "added-not-valid";

/**
 * Adds the live-needs-attribution CHECK to a job_switches table created before it had one. Does nothing when
 * the constraint exists. If the table already has rows it is added NOT VALID: new and updated rows are checked,
 * existing ones are not scanned or rejected (readJobSwitch still refuses a live row without attribution).
 * `table` is a plain lower-case identifier; it is a parameter only so a test can use a scratch table.
 */
export async function ensureJobSwitchesAttributionConstraint(table = "job_switches"): Promise<AttributionConstraintResult> {
  if (!/^[a-z_][a-z0-9_]*$/.test(table)) throw new Error(`Invalid table name: ${table}`);
  const existing = await pool.query(
    "SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass($1) AND conname = $2",
    [table, JOB_SWITCHES_ATTRIBUTION_CONSTRAINT],
  );
  if ((existing.rowCount ?? 0) > 0) return "present";
  const { rows } = await pool.query(`SELECT EXISTS (SELECT 1 FROM ${table}) AS has_rows`);
  const notValid = rows[0]?.has_rows === true;
  try {
    await pool.query(
      `ALTER TABLE ${table} ADD CONSTRAINT ${JOB_SWITCHES_ATTRIBUTION_CONSTRAINT} CHECK (${JOB_SWITCHES_ATTRIBUTION_CHECK})${notValid ? " NOT VALID" : ""}`,
    );
  } catch (err) {
    // Another process added it between the check and the ALTER: 42710 duplicate_object.
    if ((err as { code?: string }).code === "42710") return "present";
    throw err;
  }
  return notValid ? "added-not-valid" : "added";
}

async function runMigrationFile(relativePath: string) {
  assertNotJobsOnly(`run the migration ${relativePath}`);
  const migrationPath = await findMigrationPath(relativePath);
  const migrationSql = await readFile(migrationPath, "utf8");
  await pool.query(migrationSql);
}

const CANCELLATION_RECORD_FILE = "lib/db/scripts/0009_cancellation_record.sql";
export const CANCELLATION_RECORD_COLUMNS = [
  "cancelled_at",
  "cancelled_by",
  "cancelled_from_status",
  "cancel_reason",
  "cancelled_with_penalty",
  "cancel_deposit_state",
  "expired_reason",
];

/**
 * The cancellation record columns on item_requests and the request_refunds ledger (0009). Idempotent
 * (IF NOT EXISTS throughout) and cheap when there is nothing to do: ADD COLUMN IF NOT EXISTS still takes
 * a table lock, so the file only runs when a column or the ledger is actually missing. Also called by the
 * job script so expiring a request never depends on the API having restarted first.
 */
export async function ensureCancellationRecord() {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*)::int FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'item_requests' AND column_name = ANY($1)) AS columns,
            to_regclass('request_refunds') IS NOT NULL AS ledger`,
    [CANCELLATION_RECORD_COLUMNS],
  );
  if (rows[0]?.columns === CANCELLATION_RECORD_COLUMNS.length && rows[0]?.ledger === true) return;
  try {
    await runMigrationFile(CANCELLATION_RECORD_FILE);
  } catch (err) {
    // Two processes creating it at once: 42P07 duplicate_table, 42701 duplicate_column, 23505 on pg_type's unique index.
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "42701" && code !== "23505") throw err;
  }
}

const PAYMENT_CURRENCY_FILE = "lib/db/scripts/0011_payment_currency.sql";

/**
 * item_requests.payment_currency (0011): the currency a request's Stripe objects are in. Every request query
 * selects it, so a missing column would fail them all; the file is idempotent and only runs when it is absent.
 */
export async function ensurePaymentCurrencyColumn() {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = current_schema() AND table_name = 'item_requests' AND column_name = 'payment_currency') AS present`,
  );
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(PAYMENT_CURRENCY_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const HANDOFF_PIN_LOCKOUT_FILE = "lib/db/scripts/0036_handoff_pin_lockout.sql";

/** item_requests.pin_locked_until (0036): the timed lockout of handoff-code entry. Every request query selects it. */
export async function ensureHandoffPinLockoutColumn() {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = current_schema() AND table_name = 'item_requests' AND column_name = 'pin_locked_until') AS present`,
  );
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(HANDOFF_PIN_LOCKOUT_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const CONTENT_SAFEGUARDS_FILE = "lib/db/scripts/0012_content_safeguards.sql";

/**
 * Moderation columns and the blocks / reports / audit tables (0012). Item queries filter on
 * items.moderation_status, so a missing column would fail them all; the file is idempotent and only runs
 * when the column or one of the tables is absent.
 */
export async function ensureContentSafeguards() {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = current_schema() AND table_name = 'items' AND column_name = 'moderation_status') AS column_present,
            to_regclass('user_blocks') IS NOT NULL AND to_regclass('content_reports') IS NOT NULL
              AND to_regclass('moderation_actions') IS NOT NULL AS tables_present`,
  );
  if (rows[0]?.column_present === true && rows[0]?.tables_present === true) return;
  try {
    await runMigrationFile(CONTENT_SAFEGUARDS_FILE);
  } catch (err) {
    // Two processes running it at once: 42P07 duplicate_table, 42701 duplicate_column, 23505 on pg_type's unique index.
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "42701" && code !== "23505") throw err;
  }
}

const WISHLIST_HIDDEN_AT_FILE = "lib/db/scripts/0013_wishlist_hidden_at.sql";

/** wishlists.hidden_at (0013): the wishlist feed filters on it, so a missing column would fail the feed. */
export async function ensureWishlistHiddenAt() {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = current_schema() AND table_name = 'wishlists' AND column_name = 'hidden_at') AS present`,
  );
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(WISHLIST_HIDDEN_AT_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const TERMS_ACCEPTANCE_FILE = "lib/db/scripts/0014_terms_acceptance.sql";

/** users.terms_acceptance columns (0014): every /api/user read selects them, so a missing column would fail them all. */
export async function ensureTermsAcceptanceColumns() {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*)::int FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'users' AND column_name IN ('terms_accepted_at', 'terms_version')) AS present`,
  );
  if (rows[0]?.present === 2) return;
  try {
    await runMigrationFile(TERMS_ACCEPTANCE_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const AGE_CONFIRMATION_FILE = "lib/db/scripts/0016_age_confirmation.sql";

/** users.age_confirmed_at / age_region (0016): every /api/user read selects them, so a missing column would fail them all. */
export async function ensureAgeConfirmationColumns() {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*)::int FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'users' AND column_name IN ('age_confirmed_at', 'age_region')) AS present`,
  );
  if (rows[0]?.present === 2) return;
  try {
    await runMigrationFile(AGE_CONFIRMATION_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const AI_CONSENTS_FILE = "lib/db/scripts/0015_ai_consents.sql";

/** ai_consents (0015): every AI feature reads it before sending anything to OpenAI, so a missing table would fail them all. */
export async function ensureAiConsentsTable() {
  const { rows } = await pool.query(`SELECT to_regclass('ai_consents') IS NOT NULL AS present`);
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(AI_CONSENTS_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "23505") throw err;
  }
}

const RETURN_PINS_FILE = "lib/db/scripts/0049_return_pins.sql";

/** return_pins (0049): the handoff reads it to give the owner a Return PIN, so it must exist before the first pickup. */
export async function ensureReturnPinsTable() {
  const { rows } = await pool.query(`SELECT to_regclass('return_pins') IS NOT NULL AS present`);
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(RETURN_PINS_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "23505" && code !== "42710") throw err;
  }
}

const APPLE_SIGN_IN_FILE = "lib/db/scripts/0017_apple_sign_in.sql";

/** users.apple_id, apple_links and banned_apple_hashes (0017): the user reads select apple_id, so a missing column would fail them all. */
export async function ensureAppleSignInTables() {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*)::int FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'apple_id') AS col,
            to_regclass('apple_links') IS NOT NULL AS links,
            to_regclass('banned_apple_hashes') IS NOT NULL AS banned`,
  );
  if (rows[0]?.col === 1 && rows[0]?.links === true && rows[0]?.banned === true) return;
  try {
    await runMigrationFile(APPLE_SIGN_IN_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42701" && code !== "42P07" && code !== "23505") throw err;
  }
}

const CLAIM_AWARD_CREDIT_FILE = "lib/db/scripts/0018_claim_award_wallet_credit.sql";

/** deposit_settlement_operations.wallet_credited_* (0018): the claim settlement writes them, so a missing column would fail every settlement. */
export async function ensureClaimAwardCreditColumns() {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*)::int FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'deposit_settlement_operations'
                AND column_name IN ('wallet_credited_amount', 'wallet_credited_at')) AS present`,
  );
  if (rows[0]?.present === 2) return;
  try {
    await runMigrationFile(CLAIM_AWARD_CREDIT_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const WALLET_TRANSACTIONS_FILE = "lib/db/scripts/0019_wallet_transactions.sql";

/** wallet_transactions (0019): every wallet change writes a ledger row in its transaction, so a missing table would fail them all. */
export async function ensureWalletTransactionsTable() {
  const { rows } = await pool.query(`SELECT to_regclass('wallet_transactions') IS NOT NULL AS present`);
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(WALLET_TRANSACTIONS_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "23505" && code !== "42710") throw err;
  }
}

const DROP_HOLD_UNTIL_FILE = "lib/db/scripts/0020_drop_rental_payouts_hold_until.sql";

/** Drops rental_payouts.hold_until (0020), which nothing reads. Only runs while the column is still there. */
export async function ensureRentalPayoutHoldUntilDropped() {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                     WHERE table_schema = current_schema() AND table_name = 'rental_payouts' AND column_name = 'hold_until') AS present`,
  );
  if (rows[0]?.present !== true) return;
  await runMigrationFile(DROP_HOLD_UNTIL_FILE);
}

const WALLET_CHARGEBACKS_FILE = "lib/db/scripts/0021_wallet_chargebacks.sql";

/** wallet_chargebacks (0021): every wallet credit looks for debts to pay first, so a missing table would fail them all. */
export async function ensureWalletChargebacksTable() {
  const { rows } = await pool.query(`SELECT to_regclass('wallet_chargebacks') IS NOT NULL AS present`);
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(WALLET_CHARGEBACKS_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "23505" && code !== "42710") throw err;
  }
}

const PLATFORM_DISPUTES_FILE = "lib/db/scripts/0022_platform_disputes.sql";

/**
 * platform_disputes, account_review_flags, dispute_evidence and wallet_chargebacks.kind/reason/created_by (0022). The dispute webhook
 * and the deposit-release guard read platform_disputes, so a missing table would fail both. Runs while any of the objects is missing.
 */
export async function ensurePlatformDisputes() {
  const { rows } = await pool.query(
    `SELECT to_regclass('platform_disputes') IS NOT NULL AND to_regclass('account_review_flags') IS NOT NULL AND to_regclass('dispute_evidence') IS NOT NULL
            AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'wallet_chargebacks' AND column_name = 'created_by') AS present`,
  );
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(PLATFORM_DISPUTES_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "23505" && code !== "42710") throw err;
  }
}

const DISPUTE_ALERT_COLUMNS_FILE = "lib/db/scripts/0023_dispute_deadline_alerts.sql";

/** platform_disputes.evidence_due_alert_sent_at / auth_expiry_alert_sent_at (0023). The reminder sweep reads them, so they must exist. */
export async function ensureDisputeAlertColumns() {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'platform_disputes'
              AND column_name IN ('evidence_due_alert_sent_at', 'auth_expiry_alert_sent_at')) = 2 AS present`,
  );
  if (rows[0]?.present === true) return;
  await runMigrationFile(DISPUTE_ALERT_COLUMNS_FILE);
}

const DISPUTE_DEPOSIT_EXPIRY_FILE = "lib/db/scripts/0024_dispute_deposit_expiry.sql";

/** platform_disputes.urgent_manual_review / deposit_uncollectible_at / rental_completed_at / rental_completed_by (0024). The deposit expiry sweep writes them. */
export async function ensureDisputeDepositExpiryColumns() {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'platform_disputes'
              AND column_name IN ('urgent_manual_review', 'deposit_uncollectible_at', 'rental_completed_at', 'rental_completed_by')) = 4 AS present`,
  );
  if (rows[0]?.present === true) return;
  await runMigrationFile(DISPUTE_DEPOSIT_EXPIRY_FILE);
}

const EVIDENCE_UPLOADS_FILE = "lib/db/scripts/0025_evidence_uploads.sql";
const EVIDENCE_UPLOAD_PURPOSE_FILE = "lib/db/scripts/0026_evidence_upload_purpose.sql";

/** evidence_uploads (0025) and its purpose column (0026): the upload routes and the evidence validation read them. */
export async function ensureEvidenceUploadsTable() {
  const { rows } = await pool.query(`SELECT to_regclass('evidence_uploads') IS NOT NULL AS present`);
  if (rows[0]?.present !== true) {
    try {
      await runMigrationFile(EVIDENCE_UPLOADS_FILE);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== "42P07" && code !== "23505" && code !== "42710") throw err;
    }
  }
  const purpose = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'evidence_uploads' AND column_name = 'purpose') AS present`,
  );
  if (purpose.rows[0]?.present !== true) await runMigrationFile(EVIDENCE_UPLOAD_PURPOSE_FILE);
}

const DROP_ID_VERIFIED_FILE = "lib/db/scripts/0028_drop_id_verified.sql";

/** Drops users.id_verified (0028) wherever the withdrawn migration 0027 had added it. Cheap no-op once the column is gone. */
export async function ensureIdVerifiedColumnDropped() {
  const { rows } = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'id_verified') AS present`,
  );
  if (rows[0]?.present !== true) return;
  await runMigrationFile(DROP_ID_VERIFIED_FILE);
}

const BIOMETRIC_CONSENTS_FILE = "lib/db/scripts/0029_biometric_consents.sql";

/** biometric_consents (0029): POST /api/persona/create-inquiry reads it, so a missing table would stop every verification. */
export async function ensureBiometricConsentsTable() {
  const { rows } = await pool.query(`SELECT to_regclass('biometric_consents') IS NOT NULL AS present`);
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(BIOMETRIC_CONSENTS_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "23505") throw err;
  }
}

const PERSONA_REDACTIONS_FILE = "lib/db/scripts/0030_persona_redactions.sql";

const PERSONA_REDACTION_KIND_FILE = "lib/db/scripts/0032_persona_redaction_kind.sql";
const PERSONA_REDACTION_CAPS_FILE = "lib/db/scripts/0031_persona_redaction_caps.sql";

/** persona_redactions (0030) and its failed_at / admin_notified_at columns (0031): account deletion writes to it in the same transaction as the erasure. */
export async function ensurePersonaRedactionsTable() {
  const { rows } = await pool.query(`SELECT to_regclass('persona_redactions') IS NOT NULL AS present`);
  if (rows[0]?.present !== true) {
    try {
      await runMigrationFile(PERSONA_REDACTIONS_FILE);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== "42P07" && code !== "23505") throw err;
    }
  }
  const caps = await pool.query(
    `SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'persona_redactions'
              AND column_name IN ('failed_at', 'admin_notified_at')) = 2 AS present`,
  );
  if (caps.rows[0]?.present !== true) await runMigrationFile(PERSONA_REDACTION_CAPS_FILE);
  const kind = await pool.query(
    `SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'persona_redactions' AND column_name = 'kind') AS present`,
  );
  if (kind.rows[0]?.present !== true) await runMigrationFile(PERSONA_REDACTION_KIND_FILE);
}

const ADMIN_ALERT_QUEUE_FILE = "lib/db/scripts/0033_admin_alert_queue.sql";

/** admin_alert_queue (0033): report and deletion-blocked alerts wait here for the limited admin emails. */
export async function ensureAdminAlertQueueTable() {
  const { rows } = await pool.query(`SELECT to_regclass('admin_alert_queue') IS NOT NULL AS present`);
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(ADMIN_ALERT_QUEUE_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "23505") throw err;
  }
}

const SHARECOIN_HOLDS_FILE = "lib/db/scripts/0034_sharecoin_holds.sql";
const SHARECOIN_HOLDS_RESTRICT_FILE = "lib/db/scripts/0035_sharecoin_holds_restrict.sql";

/**
 * sharecoin_holds (0034): coins reserved for accepted borrows and swaps. When the table is first created, accepted requests
 * that owe coins but hold none (test data from before holds) are cancelled, once; see cancelAcceptedRequestsWithoutHolds.
 */
export async function ensureShareCoinHoldsTable() {
  const { rows } = await pool.query(`SELECT to_regclass('sharecoin_holds') IS NOT NULL AS present`);
  if (rows[0]?.present === true) {
    // A table made by the earlier CASCADE version: a request with a hold must not be deletable (0035).
    const rule = await pool.query(
      `SELECT confdeltype FROM pg_constraint WHERE conname = 'sharecoin_holds_request_id_item_requests_id_fk' AND conrelid = 'sharecoin_holds'::regclass`,
    );
    if (rule.rows[0]?.confdeltype !== "r") await runMigrationFile(SHARECOIN_HOLDS_RESTRICT_FILE);
    return;
  }
  try {
    await runMigrationFile(SHARECOIN_HOLDS_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "42P07" || code === "23505") return;
    throw err;
  }
  const { cancelAcceptedRequestsWithoutHolds } = await import("./sharecoin-funds");
  const { cancelled, withCardDeposit } = await cancelAcceptedRequestsWithoutHolds();
  if (cancelled.length > 0) console.log(`[startup-migrations] sharecoin_holds: cancelled ${cancelled.length} accepted request(s) that owed ShareCoins without a hold: ${cancelled.join(", ")}`);
  if (withCardDeposit.length > 0) console.warn(`[startup-migrations] sharecoin_holds: these cancelled requests had a card deposit to release by hand: ${withCardDeposit.join(", ")}`);
}

const PROBLEM_REPORTS_FILE = "lib/db/scripts/0037_problem_reports.sql";

/** disputes, dispute_statements, dispute_photos and transaction_condition_photos (0037): the problem-report flow. Idempotent. */
export async function ensureProblemReportTables() {
  const { rows } = await pool.query(
    `SELECT to_regclass('disputes') IS NOT NULL AND to_regclass('dispute_statements') IS NOT NULL
            AND to_regclass('dispute_photos') IS NOT NULL AND to_regclass('transaction_condition_photos') IS NOT NULL AS present`,
  );
  if (rows[0]?.present === true) return;
  try {
    await runMigrationFile(PROBLEM_REPORTS_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "42710" && code !== "23505") throw err;
  }
}

const NON_RETURN_RECOVERY_FILE = "lib/db/scripts/0038_non_return_recovery.sql";
const NON_RETURN_RECOVERY_COLUMNS: [string, string][] = [
  ["item_requests", "max_liability_amount"], ["item_requests", "replacement_value_acknowledged_at"], ["item_requests", "off_session_consent_at"],
  ["security_claims", "additional_amount"], ["security_claims", "additional_charge_status"], ["security_claims", "additional_charge_attempts"],
  ["security_claims", "additional_charge_next_attempt_at"], ["security_claims", "additional_charge_error"], ["security_claims", "additional_payment_intent_id"],
  ["security_claims", "additional_charged_at"], ["users", "borrowing_restricted_at"], ["users", "borrowing_restricted_reason"],
];

/** Non-return recovery columns (0038). Request and claim queries select them, so a missing one would fail those queries; the file is idempotent. */
export async function ensureNonReturnRecoveryColumns() {
  const pairs = NON_RETURN_RECOVERY_COLUMNS.map((_, i) => `($${i * 2 + 1}, $${i * 2 + 2})`).join(", ");
  const { rows } = await pool.query(
    `SELECT count(*)::int AS present FROM information_schema.columns
      WHERE table_schema = current_schema() AND (table_name, column_name) IN (${pairs})`,
    NON_RETURN_RECOVERY_COLUMNS.flat(),
  );
  if (rows[0]?.present === NON_RETURN_RECOVERY_COLUMNS.length) return;
  try {
    await runMigrationFile(NON_RETURN_RECOVERY_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const ITEM_VALUATION_FILE = "lib/db/scripts/0039_item_valuation.sql";

/** items.valuation, valuation_source and valuation_currency, item_requests.max_liability_currency (0039). Item queries select every column, so a missing one would fail them; the file is idempotent. */
export async function ensureItemValuationColumns() {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS present FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND ((table_name = 'items' AND column_name IN ('valuation', 'valuation_source', 'valuation_currency'))
          OR (table_name = 'item_requests' AND column_name = 'max_liability_currency'))`,
  );
  if (rows[0]?.present === 4) return;
  try {
    await runMigrationFile(ITEM_VALUATION_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const VALUATION_CACHE_FILE = "lib/db/scripts/0040_valuation_cache.sql";
const VALUATION_CACHE_PHOTOS_FILE = "lib/db/scripts/0041_valuation_cache_photos.sql";

/** valuation_cache (0040, 0041): the saved answers of AI valuations, matched by photo fingerprints. Reads and writes of it are best-effort, but the table should exist; both files are idempotent. */
export async function ensureValuationCacheTable() {
  const { rows } = await pool.query(`SELECT to_regclass('valuation_cache') IS NOT NULL AS present`);
  if (!rows[0]?.present) await runMigrationFile(VALUATION_CACHE_FILE);
  const columns = await pool.query(
    `SELECT count(*)::int AS present FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'valuation_cache' AND column_name IN ('scope', 'image_signatures', 'answer')`,
  );
  if (columns.rows[0]?.present !== 3) await runMigrationFile(VALUATION_CACHE_PHOTOS_FILE);
}

const CLAIM_BORROWER_EVIDENCE_FILE = "lib/db/scripts/0042_claim_borrower_evidence.sql";

/** security_claims.borrower_evidence (0042): claim queries select every column, so a missing one would fail them; the file is idempotent. */
export async function ensureClaimBorrowerEvidenceColumn() {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS present FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'security_claims' AND column_name = 'borrower_evidence'`,
  );
  if (rows[0]?.present === 1) return;
  await runMigrationFile(CLAIM_BORROWER_EVIDENCE_FILE);
}

const ONBOARDING_TUTORIAL_FILE = "lib/db/scripts/0045_onboarding_tutorial.sql";

/** users.onboarding_tutorial_completed_at (0045): every user query selects the whole row, so a missing column would fail them; the file is idempotent. */
export async function ensureOnboardingTutorialColumn() {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS present FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'onboarding_tutorial_completed_at'`,
  );
  if (rows[0]?.present === 1) return;
  await runMigrationFile(ONBOARDING_TUTORIAL_FILE);
}

const REFERRAL_REWARDS_FILE = "lib/db/scripts/0046_referral_rewards.sql";

/** referrals.referred_verified_at and reward_outcome (0046): the reward queries read them, so a missing column would fail them; the file is idempotent. */
export async function ensureReferralRewardColumns() {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS present FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'referrals' AND column_name IN ('referred_verified_at', 'reward_outcome')`,
  );
  if (rows[0]?.present === 2) return;
  await runMigrationFile(REFERRAL_REWARDS_FILE);
}

const PAID_EXTENSIONS_FILE = "lib/db/scripts/0048_paid_extensions.sql";

/** extension_requests payment columns and rental_payouts.kind (0048): the extension and payout queries select every column; the file is idempotent. */
export async function ensurePaidExtensionColumns() {
  const { rows } = await pool.query(
    `SELECT count(*)::int AS present FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND ((table_name = 'extension_requests' AND column_name IN ('rental_amount', 'processing_fee', 'payment_status', 'payment_attempts', 'payment_intent_id', 'payment_error', 'charged_at'))
          OR (table_name = 'rental_payouts' AND column_name = 'kind'))`,
  );
  if (rows[0]?.present === 8) return;
  try {
    await runMigrationFile(PAID_EXTENSIONS_FILE);
  } catch (err) {
    if ((err as { code?: string }).code !== "42701") throw err;
  }
}

const MEMBER_ENTITLEMENTS_FILE = "lib/db/scripts/0047_member_entitlements.sql";

/** users.stripe_tier and iap_subscriptions (0047): every plan check reads them, so a missing one would fail them; the file is idempotent. */
export async function ensureMemberEntitlements() {
  const { rows } = await pool.query(
    `SELECT (to_regclass('iap_subscriptions') IS NOT NULL) AS table_present,
            (SELECT count(*)::int FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'users' AND column_name = 'stripe_tier') AS column_present`,
  );
  if (rows[0]?.table_present && rows[0]?.column_present === 1) return;
  try {
    await runMigrationFile(MEMBER_ENTITLEMENTS_FILE);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code !== "42P07" && code !== "42701" && code !== "23505") throw err;
  }
}

const POSTAL_AREAS_FILE = "lib/db/scripts/0043_postal_areas_and_user_coordinates.sql";
const POSTAL_AREAS_SEED_FILE = "lib/db/scripts/0044_postal_areas_seed.sql";
/** A seeded table has about 1,650 areas; fewer than this means it is missing or was only partly filled. */
const POSTAL_AREAS_MIN_ROWS = 1000;

/** postal_areas and users.default_latitude/default_longitude (0043), then the areas themselves (0044). Both files are idempotent. */
export async function ensurePostalAreas() {
  const columns = await pool.query(
    `SELECT (to_regclass('postal_areas') IS NOT NULL) AS table_present,
            (SELECT count(*)::int FROM information_schema.columns
              WHERE table_schema = current_schema() AND table_name = 'users' AND column_name IN ('default_latitude', 'default_longitude')) AS user_columns`,
  );
  if (!columns.rows[0]?.table_present || columns.rows[0]?.user_columns !== 2) await runMigrationFile(POSTAL_AREAS_FILE);
  const { rows } = await pool.query(`SELECT count(*)::int AS n FROM postal_areas`);
  if ((rows[0]?.n ?? 0) < POSTAL_AREAS_MIN_ROWS) await runMigrationFile(POSTAL_AREAS_SEED_FILE);
}

export const LOCATION_REPAIR_MARKER = "migration:location-areas";

const FSA_OF = (column: string) => `upper(left(regexp_replace(coalesce(${column}, ''), '[\\s-]', '', 'g'), 3))`;
const LOOKS_LIKE_POSTAL_CODE = (column: string) => `regexp_replace(coalesce(${column}, ''), '[\\s-]', '', 'g') ~* '^[A-Z][0-9][A-Z]([0-9][A-Z][0-9])?$'`;

/**
 * One-off, when location moved to postal areas. Mobile used to save the typed city into default_postal_code; web saved whatever was typed.
 *  1. A member whose saved postal code is a real Canadian area keeps it: the postal code is cut to the area, the city becomes the area's
 *     name and the area's centre point is saved on them.
 *  2. Any other text in default_postal_code is not a postal code: it moves to default_city when that is empty, and the postal code is cleared.
 *  3. Everyone still without a centre point has to set a postal code once, so their setup flag is switched off.
 *  4. Items without coordinates take them from their own postal area (items.address) when it is one, else from their owner's saved centre point.
 * The marker row makes it run once. Returns what it changed.
 */
export async function repairLocationsToPostalAreas() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const marker = await client.query(
      `INSERT INTO scheduled_job_runs (job_name, last_started_at, last_success_at, last_status, run_count)
       VALUES ($1, now(), now(), 'ok', 1) ON CONFLICT (job_name) DO NOTHING RETURNING job_name`,
      [LOCATION_REPAIR_MARKER],
    );
    if (marker.rowCount === 0) { await client.query("ROLLBACK"); return null; }
    const matched = await client.query(
      `UPDATE users u SET default_postal_code = a.fsa, default_city = a.name, default_latitude = a.latitude, default_longitude = a.longitude
         FROM postal_areas a
        WHERE u.default_latitude IS NULL AND ${LOOKS_LIKE_POSTAL_CODE("u.default_postal_code")} AND ${FSA_OF("u.default_postal_code")} = a.fsa`,
    );
    const cleaned = await client.query(
      `UPDATE users SET default_city = coalesce(nullif(trim(default_city), ''), trim(default_postal_code)), default_postal_code = NULL
        WHERE default_latitude IS NULL AND default_postal_code IS NOT NULL`,
    );
    const reset = await client.query(
      `UPDATE users SET has_completed_location_setup = false WHERE has_completed_location_setup = true AND default_latitude IS NULL`,
    );
    const itemsFromArea = await client.query(
      `UPDATE items i SET latitude = a.latitude, longitude = a.longitude
         FROM postal_areas a
        WHERE i.latitude IS NULL AND ${LOOKS_LIKE_POSTAL_CODE("i.address")} AND ${FSA_OF("i.address")} = a.fsa`,
    );
    const itemsFromOwner = await client.query(
      `UPDATE items i SET latitude = u.default_latitude, longitude = u.default_longitude
         FROM users u
        WHERE i.latitude IS NULL AND i.owner_id = u.id AND u.default_latitude IS NOT NULL`,
    );
    const result = {
      usersKept: matched.rowCount ?? 0,
      usersCleaned: cleaned.rowCount ?? 0,
      usersReset: reset.rowCount ?? 0,
      itemsFromArea: itemsFromArea.rowCount ?? 0,
      itemsFromOwner: itemsFromOwner.rowCount ?? 0,
    };
    await client.query(`UPDATE scheduled_job_runs SET state = $2::jsonb WHERE job_name = $1`, [LOCATION_REPAIR_MARKER, JSON.stringify(result)]);
    await client.query("COMMIT");
    console.log(`[startup-migrations] locations: ${JSON.stringify(result)}`);
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export const SNAP_LISTINGS_MARKER = "migration:snap-listings-to-areas";
/** A listing whose own coordinates are farther than this from every postal area is not in Canada, so its coordinates mean nothing here. */
export const SNAP_MAX_KM = 100;

/**
 * One-off, after location moved to postal areas: every listing that still has precise coordinates (from the old IP lookup or a typed
 * address) is moved to the centre of a postal area, so all listings carry area-level locations.
 *  - Within SNAP_MAX_KM of an area: the nearest area's centre, and its code, name and province are saved on the listing.
 *  - Otherwise the coordinates are not in Canada (an IP lookup from a server abroad, for example), so the listing takes its owner's
 *    saved area; an owner with none leaves the listing without coordinates, as for a new member's first listing, and editing it
 *    gives it the owner's area.
 * Listings already exactly at an area's centre are left alone. What each listing had is kept in the marker row's state, so it can be
 * put back. Pass `itemIds` to limit it to those listings (tests); that run leaves no marker and may repeat. Returns what it changed.
 */
export async function snapListingsToPostalAreas(options: { itemIds?: number[] } = {}) {
  const scoped = options.itemIds !== undefined;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (!scoped) {
      const marker = await client.query(
        `INSERT INTO scheduled_job_runs (job_name, last_started_at, last_success_at, last_status, run_count)
         VALUES ($1, now(), now(), 'ok', 1) ON CONFLICT (job_name) DO NOTHING RETURNING job_name`,
        [SNAP_LISTINGS_MARKER],
      );
      if (marker.rowCount === 0) { await client.query("ROLLBACK"); return null; }
    }
    const { rows } = await client.query(
      `SELECT p.id, p.owner_id, p.latitude::float8 AS lat, p.longitude::float8 AS lon, n.fsa, n.name, n.province, n.latitude AS area_lat, n.longitude AS area_lon, n.km
         FROM (SELECT i.id, i.owner_id, i.latitude, i.longitude FROM items i
                WHERE i.latitude IS NOT NULL AND i.longitude IS NOT NULL
                  AND NOT EXISTS (SELECT 1 FROM postal_areas a WHERE a.latitude = i.latitude AND a.longitude = i.longitude)
                  AND ($1::int[] IS NULL OR i.id = ANY($1::int[]))) p
         CROSS JOIN LATERAL (
           SELECT a.fsa, a.name, a.province, a.latitude, a.longitude,
                  111.2 * sqrt(power(p.latitude::float8 - a.latitude::float8, 2) + power((p.longitude::float8 - a.longitude::float8) * cos(radians(p.latitude::float8)), 2)) AS km
             FROM postal_areas a ORDER BY km LIMIT 1) n
        ORDER BY p.id`,
      [scoped ? options.itemIds : null],
    );
    const result = { snapped: 0, fromOwner: 0, cleared: 0 };
    const before: Record<string, { latitude: number; longitude: number }> = {};
    for (const row of rows) {
      let target: { fsa: string; name: string; province: string; latitude: string; longitude: string } | null = null;
      if (row.km <= SNAP_MAX_KM) {
        target = { fsa: row.fsa, name: row.name, province: row.province, latitude: row.area_lat, longitude: row.area_lon };
        result.snapped++;
      } else {
        const owner = await client.query(
          `SELECT a.fsa, a.name, a.province, a.latitude, a.longitude FROM users u JOIN postal_areas a ON a.fsa = u.default_postal_code WHERE u.id = $1`,
          [row.owner_id],
        );
        target = owner.rows[0] ?? null;
        if (target) result.fromOwner++; else result.cleared++;
      }
      before[row.id] = { latitude: row.lat, longitude: row.lon };
      await client.query(
        `UPDATE items SET latitude = $2, longitude = $3, address = $4, city = $5, state = $6, updated_at = now() WHERE id = $1`,
        [row.id, target?.latitude ?? null, target?.longitude ?? null, target?.fsa ?? null, target?.name ?? null, target?.province ?? null],
      );
    }
    if (!scoped) {
      await client.query(`UPDATE scheduled_job_runs SET state = $2::jsonb WHERE job_name = $1`, [SNAP_LISTINGS_MARKER, JSON.stringify({ ...result, before })]);
    }
    await client.query("COMMIT");
    if (!scoped) console.log(`[startup-migrations] listings snapped to postal areas: ${JSON.stringify(result)}`);
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export const CLEAR_PAUSED_ITEMS_MARKER = "migration:clear-paused-items";

/**
 * One-off: the Pause listing feature was removed (2026-11-29), so an item it left unavailable has no way back except Relist. This makes
 * available again every item that is unavailable for no other reason: not deleted, not expired, not removed by moderators, not swapped or
 * given away, its owner active (not deactivated, banned, deleted or deleting), no live request and no open claim on it. The marker row
 * makes it run once; the update is also harmless to repeat. Returns the ids it changed.
 */
export async function clearLeftoverPausedItems(): Promise<number[]> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const marker = await client.query(
      `INSERT INTO scheduled_job_runs (job_name, last_started_at, last_success_at, last_status, run_count)
       VALUES ($1, now(), now(), 'ok', 1) ON CONFLICT (job_name) DO NOTHING RETURNING job_name`,
      [CLEAR_PAUSED_ITEMS_MARKER],
    );
    if (marker.rowCount === 0) { await client.query("ROLLBACK"); return []; }
    const { rows } = await client.query(
      `UPDATE items SET is_available = true, updated_at = now()
        WHERE is_available = false AND is_deleted = false
          AND moderation_status = 'visible'
          AND (listing_expires_at IS NULL OR listing_expires_at > now())
          AND COALESCE(is_swapped, false) = false
          AND NOT EXISTS (SELECT 1 FROM item_requests g WHERE g.item_id = items.id AND g.request_type = 'GIFT' AND g.status IN ('COMPLETED', 'COMPLETED_EARLY'))
          AND EXISTS (SELECT 1 FROM users u WHERE u.id = items.owner_id AND COALESCE(u.account_status, 'active') = 'active' AND u.deletion_requested_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM item_requests r WHERE r.item_id = items.id AND r.status = ANY($1))
          AND NOT EXISTS (SELECT 1 FROM security_claims c JOIN item_requests cr ON cr.id = c.request_id WHERE cr.item_id = items.id AND c.status = ANY($2))
        RETURNING id`,
      [[...ACTIVE_ITEM_REQUEST_STATUSES], [...ACTIVE_CLAIM_STATUSES]],
    );
    const ids = rows.map((r: { id: number }) => r.id).sort((a: number, b: number) => a - b);
    await client.query(`UPDATE scheduled_job_runs SET state = $2::jsonb WHERE job_name = $1`, [CLEAR_PAUSED_ITEMS_MARKER, JSON.stringify({ itemIds: ids })]);
    await client.query("COMMIT");
    console.log(`[startup-migrations] paused items: made ${ids.length} leftover paused item(s) available again${ids.length ? `: ${ids.join(", ")}` : ""}`);
    return ids;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function applyStartupMigrations() {
  assertNotJobsOnly("run the startup migrations");
  // The app creates it on first use too; the scheduled script needs it to exist and never creates tables.
  await createTableIfMissing(RATE_LIMIT_STORE_SQL);
  for (const relativePath of migrationRelativePaths) {
    await runMigrationFile(relativePath);
  }
  await ensureCancellationRecord();
  await ensurePaymentCurrencyColumn();
  await ensureHandoffPinLockoutColumn();
  await ensureNonReturnRecoveryColumns();
  await ensureItemValuationColumns();
  await ensureValuationCacheTable();
  await ensureClaimBorrowerEvidenceColumn();
  await rederiveVerifiedConditionRatings();
  await ensureContentSafeguards();
  await ensureWishlistHiddenAt();
  await ensureTermsAcceptanceColumns();
  await ensureAiConsentsTable();
  await ensureAgeConfirmationColumns();
  await ensureAppleSignInTables();
  await ensureClaimAwardCreditColumns();
  await ensureWalletTransactionsTable();
  await ensureWalletChargebacksTable();
  await ensurePlatformDisputes();
  await ensureDisputeAlertColumns();
  await ensureDisputeDepositExpiryColumns();
  await ensureEvidenceUploadsTable();
  await ensureIdVerifiedColumnDropped();
  await ensureBiometricConsentsTable();
  await ensureAdminAlertQueueTable();
  await ensureShareCoinHoldsTable();
  await ensureProblemReportTables();
  await ensurePersonaRedactionsTable();
  await ensureRentalPayoutHoldUntilDropped();
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensureJobSwitchesAttributionConstraint();
  await clearLeftoverPausedItems();
  await ensureOnboardingTutorialColumn();
  await ensureReferralRewardColumns();
  await ensureMemberEntitlements();
  await ensurePaidExtensionColumns();
  await ensureReturnPinsTable();
  await ensurePostalAreas();
  await repairLocationsToPostalAreas();
  await snapListingsToPostalAreas();
}
