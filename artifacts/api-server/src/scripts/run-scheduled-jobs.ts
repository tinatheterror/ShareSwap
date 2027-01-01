// First: restarts the process on the current time zone rules (the Scheduled Deployment starts this file with plain `node`).
import "../tz-rules";
import { timeZoneBootLine } from "../request-dates";
import { pathToFileURL } from "node:url";
import type { ScheduledJobRunners } from "../routes/routes";
import { heartbeatAfterRun } from "../heartbeat";
import { JOB_ALERTS_JOB, runJobAlertMonitor, type MonitorDeps } from "../job-alerts";
import { REQUEST_EXPIRY_JOB, resolveJobSwitch, type SwitchDecision } from "../job-switches";
import { allowScheduledJobsProcess, jobsOnlyMode } from "@workspace/db/jobs-only";
import {
  EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS,
  buildExpirySweepOptions,
  resolveJobMode,
  resolveRemindersEnabled,
  type JobMode,
} from "../scheduled-job-options";

// Re-exported so existing imports (and this script's tests) keep working.
export { EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS, buildExpirySweepOptions, resolveJobMode, resolveRemindersEnabled };
export type { JobMode };

// One entry point for the Scheduled Deployment (cron `* * * * *`, command
// `node artifacts/api-server/dist/run-scheduled-jobs.mjs`; locally `pnpm jobs:run`).
//
// Replit's scheduler has a 1-minute floor and NO concurrency limit, so every run first takes a
// Postgres advisory lock and exits quietly if another run holds it (counted in scheduled_job_runs).
// Slow jobs are gated by their own last_success_at in that table, so the once-a-minute cron
// runs each of them only when due.
//
// Nothing here replaces the in-process timers in routes.ts; both can run, because every pass
// claims its rows (UPDATE ... WHERE status = ..., operation tokens, at-most-once reminder stamp).
//
// It runs only in the separate jobs project, and refuses unless JOBS_ONLY=true (lib/db/src/jobs-only.ts). It never changes the database's
// structure: the main app creates every table, and a missing one stops the run before anything happens (findMissingSchema). Deleting
// accounts is the main app's job alone: there is no step for it here.
//
// The database is named by two settings of its own, never by DATABASE_URL (which Replit manages, and may point at the jobs project's own
// blank database): JOBS_DATABASE_URL (the production connection string) and JOBS_DATABASE_HOST (the host name it must have). A missing or
// different one stops the run before anything connects (resolveJobsDatabase). Every run prints the host and database name.
//
// Invocation:
//   (no flag)   what the Scheduled Deployment runs: lock, bookkeeping, every step as configured.
//   --dry-run   `pnpm jobs:run`. Safe on any database: only the expiry and handoff sweeps run, as
//               reports; no lock, no scheduled_job_runs writes, no reminders, no Stripe, no cleanup.
//   --live      `pnpm jobs:run:live`. Same as the deployed run, but prints a loud warning naming the
//               database host and the live steps, then waits LIVE_WARNING_DELAY_MS first.
//
// Switches (all read from the environment, so going live never needs a code change):
//   SCHEDULED_JOBS_EXPIRY_MODE         off | dry-run (default) | live
//   SCHEDULED_JOBS_EXPIRY_REMINDERS    off (default) | on     all expiry reminders: borrows/rentals 4h, swaps/gifts 72h and 24h
//   SCHEDULED_JOBS_HANDOFF_MODE        off | dry-run (default) | live
//   ACCOUNT_DELETION_FINALIZE_MODE     never runs anything here; set it like the main app's so job-alerts watches the main app's deletions
//   HEARTBEAT_URL                      optional: requested once at the end of every real run that finished
//                                      without a failed step (heartbeat.ts), for an external dead-man's-switch monitor
// Anything unrecognised is a dry run, never a live one.
//
// Every step also honours a kill switch in the database: a job_switches row named after the step
// (return-recovery, request-expiry, handoff-deadlines, overdue-reminders, rate-limit-cleanup, earnings-release, return-pin-release, deposit-payment-reminders, deposit-open-notifications, claim-response-reminders, extension-expiry, job-alerts; mode
// live | dry-run | off) overrides the environment mode in either direction; no row means the
// environment decides; a table that cannot be read skips the step for that run (nothing is run,
// nothing is enabled). Steps with no dry-run (all but the two sweeps) skip on dry-run. A skipped step
// leaves its last_success_at alone. The in-process timers share these rows but record themselves as
// timer:<job>, so a timer's run never makes this script skip a step. Report-only runs (--dry-run)
// never read the switches.

export const LOCK_NAME = "shareswap:scheduled-jobs";
/** A hung step would hold the lock and skip every later run, so the whole process gives up. */
export const RUN_TIMEOUT_MS = 5 * 60_000;
/** Cron jitter: a job "every 10 min" is due after 9m30s so it does not drift to every 11. */
export const DUE_TOLERANCE_MS = 30_000;
export const OVERDUE_REMINDER_EVERY_MS = 6 * 3_600_000;
export const RATE_LIMIT_CLEANUP_EVERY_MS = 10 * 60_000;
/**
 * The message jobs run as often as the API server's timers do. Written out here, not imported, because importing the job modules loads the
 * database before the secrets check; a test checks each equals the interval exported next to its job.
 */
export const DEPOSIT_PAYMENT_REMINDER_STEP_EVERY_MS = 5 * 60_000;
export const CLAIM_RESPONSE_REMINDER_STEP_EVERY_MS = 10 * 60_000;
export const DEPOSIT_OPEN_STEP_EVERY_MS = 10 * 60_000;
export const EXTENSION_EXPIRY_STEP_EVERY_MS = 5 * 60_000;
const MAX_REPORTED_LINES = 500;

// ── Secrets ─────────────────────────────────────────────────────────────────────

/**
 * Names only, never values. Stripe keys (stripe.server.ts) and the Resend email settings (mail.ts)
 * are all environment variables.
 */
export const REQUIRED_SECRETS: ReadonlyArray<string | readonly string[]> = [
  "JOBS_DATABASE_URL",
  "JOBS_DATABASE_HOST",
  "STRIPE_SECRET_KEY",
  "STRIPE_PUBLISHABLE_KEY",
  "RESEND_API_KEY",
  "EMAIL_FROM",
];

export function findMissingSecrets(
  env: NodeJS.ProcessEnv,
  { reportOnly = false }: { reportOnly?: boolean } = {},
): string[] {
  const present = (name: string) => (env[name] ?? "").trim() !== "";
  const missing: string[] = [];
  // A report-only run never touches Stripe or Resend, so it needs only the database.
  for (const requirement of reportOnly ? (["JOBS_DATABASE_URL", "JOBS_DATABASE_HOST"] as const) : REQUIRED_SECRETS) {
    if (typeof requirement === "string") {
      if (!present(requirement)) missing.push(requirement);
    } else if (!requirement.some(present)) {
      missing.push(requirement.join(" or "));
    }
  }
  return missing;
}

// ── The database must already be prepared ───────────────────────────────────────

const REQUIRED_TABLES = ["rate_limit_store", "scheduled_job_runs", "job_switches", "request_refunds"] as const;

/** The tables and item_requests columns the jobs write or select that are not there yet. Only reads the catalogue. */
export async function findMissingSchema(query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>): Promise<string[]> {
  const missing: string[] = [];
  for (const table of REQUIRED_TABLES) {
    const { rows } = await query("SELECT to_regclass($1) IS NOT NULL AS present", [table]);
    if (rows[0]?.present !== true) missing.push(`table ${table}`);
  }
  const { CANCELLATION_RECORD_COLUMNS } = await import("../startup-migrations");
  const columns = [...CANCELLATION_RECORD_COLUMNS, "payment_currency"];
  const { rows } = await query(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'item_requests' AND column_name = ANY($1)",
    [columns],
  );
  const found = new Set(rows.map((row) => row.column_name));
  for (const column of columns) if (!found.has(column)) missing.push(`column item_requests.${column}`);
  return missing;
}

// ── Command line ────────────────────────────────────────────────────────────────

export const LIVE_WARNING_DELAY_MS = 5_000;

export type InvocationMode = "deployed" | "dry-run" | "live";

/** Throws on conflicting or unknown flags so a typo can never fall through to a live run. */
export function parseInvocation(argv: readonly string[]): InvocationMode {
  const flags = argv.filter((arg) => arg.startsWith("-"));
  const unknown = flags.filter((flag) => flag !== "--dry-run" && flag !== "--live");
  if (unknown.length > 0) throw new Error(`Unknown option(s): ${unknown.join(", ")}. Use --dry-run or --live.`);
  const dry = flags.includes("--dry-run");
  const live = flags.includes("--live");
  if (dry && live) throw new Error("--dry-run and --live cannot be combined.");
  return dry ? "dry-run" : live ? "live" : "deployed";
}

export type JobsDatabase = { ok: true; url: string; host: string; name: string } | { ok: false; problem: string };

const HOST_NAME = /^[a-z0-9_]([a-z0-9._-]*[a-z0-9_])?$/;

/**
 * The database this run may use: JOBS_DATABASE_URL, provided its host is exactly JOBS_DATABASE_HOST. No message ever contains the
 * connection string, user or password, including when a whole connection string was pasted into the host setting.
 */
export function resolveJobsDatabase(env: NodeJS.ProcessEnv): JobsDatabase {
  const refuse = (problem: string): JobsDatabase => ({ ok: false, problem });
  const url = (env.JOBS_DATABASE_URL ?? "").trim();
  const expected = (env.JOBS_DATABASE_HOST ?? "").trim().toLowerCase();
  if (!url) return refuse("JOBS_DATABASE_URL is not set.");
  if (!expected) return refuse("JOBS_DATABASE_HOST is not set.");
  if (!HOST_NAME.test(expected)) {
    return refuse("JOBS_DATABASE_HOST must be the host name alone: no postgresql://, user, password, port, slash or space.");
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refuse("JOBS_DATABASE_URL is not a connection string. It must start with postgresql:// (without psql or quotes).");
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    return refuse("JOBS_DATABASE_URL must start with postgresql://.");
  }
  // The database driver lets these replace the host in the address, which would get round the comparison below.
  if (parsed.searchParams.has("host") || parsed.searchParams.has("hostaddr")) {
    return refuse("JOBS_DATABASE_URL must not have a host= or hostaddr= option.");
  }
  const host = parsed.hostname.toLowerCase();
  const name = parsed.pathname.slice(1);
  if (!HOST_NAME.test(host) || !name) return refuse("JOBS_DATABASE_URL has no readable host name and database name.");
  if (host !== expected) {
    return refuse(`wrong database: JOBS_DATABASE_URL points at host ${host}, but JOBS_DATABASE_HOST is ${expected}.`);
  }
  return { ok: true, url, host, name };
}

/** Host only; never the URL, user or password. */
export function databaseHost(env: NodeJS.ProcessEnv): string {
  try {
    return new URL(env.JOBS_DATABASE_URL ?? "").hostname || "(unknown host)";
  } catch {
    return "(unparseable JOBS_DATABASE_URL)";
  }
}

export function liveWarning(env: NodeJS.ProcessEnv): string {
  const bar = "!".repeat(78);
  const expiry = resolveJobMode(env.SCHEDULED_JOBS_EXPIRY_MODE);
  const handoff = resolveJobMode(env.SCHEDULED_JOBS_HANDOFF_MODE);
  const reminders = resolveRemindersEnabled(env.SCHEDULED_JOBS_EXPIRY_REMINDERS);
  return [
    bar,
    "!! LIVE RUN — this will change real data on the database below.",
    `!! database host: ${databaseHost(env)}`,
    "!! return-recovery:  LIVE (finishes approved returns; calls Stripe)",
    "!! overdue-reminders: LIVE every 6h (notifications, push, overdue stages, penalties)",
    "!! rate-limit-cleanup: LIVE (deletes expired rows)",
    `!! request-expiry:   ${expiry.toUpperCase()}${expiry === "off" ? "" : `; reminders ${reminders ? "ON (sends notifications + push)" : "off"}`}`,
    `!! handoff-deadlines: ${handoff.toUpperCase()}`,
    `!! Starting in ${LIVE_WARNING_DELAY_MS / 1000}s — press Ctrl+C now to abort. For a safe report use: pnpm jobs:run`,
    bar,
  ].join("\n");
}

// ── Switches ────────────────────────────────────────────────────────────────────

// ── Gating and de-duplication ───────────────────────────────────────────────────

export function isDue(lastSuccessAt: Date | null, everyMs: number, now: Date): boolean {
  if (everyMs <= 0 || !lastSuccessAt) return true;
  return now.getTime() - lastSuccessAt.getTime() >= everyMs - DUE_TOLERANCE_MS;
}

/**
 * A dry run repeats every minute; report a line only when it was not in the previous run's
 * set. The stored set is replaced each run, so a candidate that disappears and returns is
 * reported again.
 */
export function newDryRunLines(
  previous: Record<string, unknown> | undefined,
  current: string[],
): { fresh: string[]; state: Record<string, unknown> } {
  const seen = new Set(Array.isArray(previous?.reported) ? (previous!.reported as string[]) : []);
  return {
    fresh: current.filter((line) => !seen.has(line)),
    state: { reported: current.slice(0, MAX_REPORTED_LINES) },
  };
}

// ── Run orchestration (database-free; the store and lock are injected) ──────────

export interface JobContext {
  now: Date;
  state: Record<string, unknown>;
  log: (line: string) => void;
}

export interface JobResult {
  summary: string;
  /** Replaces the stored state when given; omit to keep it. */
  state?: Record<string, unknown>;
  /**
   * The step did not run (its kill switch is off or could not be read). It is recorded as skipped and
   * leaves last_success_at alone, so a slow step is not held back after the switch is turned on again.
   */
  skipped?: boolean;
}

export interface JobStep {
  name: string;
  /** 0 = every run. */
  everyMs: number;
  run(ctx: JobContext): Promise<JobResult>;
}

export interface JobStore {
  /** Null when another run holds the lock. */
  acquireLock(): Promise<{ release(): Promise<void> } | null>;
  load(name: string): Promise<{ lastSuccessAt: Date | null; state: Record<string, unknown> } | null>;
  markStarted(name: string, now: Date): Promise<void>;
  markFinished(
    name: string,
    outcome: { ok: boolean; skipped?: boolean; error?: string; state?: Record<string, unknown>; now: Date },
  ): Promise<void>;
  /** Returns the running total of skipped runs. */
  recordSkip(now: Date): Promise<number>;
}

export interface StepOutcome {
  name: string;
  status: "ok" | "failed" | "not_due" | "skipped";
  summary?: string;
  error?: string;
}

export interface RunReport {
  skipped: boolean;
  skippedTotal?: number;
  outcomes: StepOutcome[];
  /** Skipped runs are healthy (0); a failed step makes the cron run fail (1). */
  exitCode: 0 | 1;
}

const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function runScheduledJobs({
  steps,
  store,
  now = () => new Date(),
  log = (line) => console.log(line),
  logError = (line) => console.error(line),
}: {
  steps: JobStep[];
  store: JobStore;
  now?: () => Date;
  log?: (line: string) => void;
  logError?: (line: string) => void;
}): Promise<RunReport> {
  const lock = await store.acquireLock();
  if (!lock) {
    let total: number | undefined;
    try {
      total = await store.recordSkip(now());
    } catch (err) {
      logError(`[scheduled-jobs] could not record the skipped run: ${errorMessage(err)}`);
    }
    log(
      `[scheduled-jobs] SKIPPED: another run holds the advisory lock "${LOCK_NAME}"` +
        (total === undefined ? "" : ` (skipped runs so far: ${total})`),
    );
    return { skipped: true, skippedTotal: total, outcomes: [], exitCode: 0 };
  }

  const outcomes: StepOutcome[] = [];
  try {
    for (const step of steps) {
      const startedAt = now();
      try {
        const row = await store.load(step.name);
        if (!isDue(row?.lastSuccessAt ?? null, step.everyMs, startedAt)) {
          outcomes.push({ name: step.name, status: "not_due" });
          continue;
        }
        await store.markStarted(step.name, startedAt);
        const result = await step.run({
          now: startedAt,
          state: row?.state ?? {},
          log: (line) => log(line),
        });
        await store.markFinished(step.name, { ok: true, skipped: result.skipped, state: result.state, now: now() });
        outcomes.push({ name: step.name, status: result.skipped ? "skipped" : "ok", summary: result.summary });
        log(`[scheduled-jobs] ${step.name}: ${result.summary}`);
      } catch (err) {
        const message = errorMessage(err);
        outcomes.push({ name: step.name, status: "failed", error: message });
        logError(`[scheduled-jobs] ${step.name} FAILED: ${message}`);
        await store
          .markFinished(step.name, { ok: false, error: message.slice(0, 500), now: now() })
          .catch(() => {});
      }
    }
  } finally {
    await lock.release().catch((err) => logError(`[scheduled-jobs] lock release failed: ${errorMessage(err)}`));
  }
  return {
    skipped: false,
    outcomes,
    exitCode: outcomes.some((o) => o.status === "failed") ? 1 : 0,
  };
}

// ── The steps ───────────────────────────────────────────────────────────────────

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * `reportOnly` (the --dry-run invocation) ignores the environment switches: the expiry and
 * handoff sweeps run as pure reports (nothing expires, no reminder is sent) and every step
 * that writes, notifies or calls Stripe is left out.
 */
export function buildSteps(
  jobs: ScheduledJobRunners,
  env: NodeJS.ProcessEnv,
  deleteExpiredRateLimitRows: () => Promise<number>,
  {
    reportOnly = false,
    resolveSwitch,
    jobAlerts,
  }: {
    reportOnly?: boolean;
    /** The job alert monitor's lookups and mail sender. Without them the monitor is not a step (tests, and runs that only report). */
    jobAlerts?: Pick<MonitorDeps, "query" | "checks" | "send">;
    /**
     * Reads a job's kill switch from job_switches (plain job name), given the mode the environment asks
     * for. A row wins over the environment; no row means the environment; an unreadable table skips the
     * step (nothing runs, nothing is enabled). Without it the environment alone decides.
     */
    resolveSwitch?: (name: string, envMode: JobMode) => Promise<SwitchDecision>;
  } = {},
): JobStep[] {
  if (reportOnly) return buildReportOnlySteps(jobs);
  const expiryMode = resolveJobMode(env.SCHEDULED_JOBS_EXPIRY_MODE);
  const reminders = resolveRemindersEnabled(env.SCHEDULED_JOBS_EXPIRY_REMINDERS);
  const handoffMode = resolveJobMode(env.SCHEDULED_JOBS_HANDOFF_MODE);
  const steps: JobStep[] = [];

  type Gate = { run: true; mode: Exclude<JobMode, "off"> } | { run: false; result: JobResult };
  const skip = (summary: string): Gate => ({ run: false, result: { summary, skipped: true } });
  /**
   * The step's kill switch (job_switches, plain job name). A row wins over envMode, no row means envMode,
   * and a switch that cannot be read skips the step. Off skips it; dry-run skips a job that has no dry-run.
   * Without a resolver the environment alone decides.
   */
  async function gate(name: string, envMode: JobMode, supportsDryRun: boolean, log: (line: string) => void): Promise<Gate> {
    if (!resolveSwitch) return envMode === "off" ? skip("mode=off skipped") : { run: true, mode: envMode };
    const decision = await resolveSwitch(name, envMode);
    if (!decision.ok) {
      log(`[${name}] SKIPPED: could not read the job switch (${decision.error}); nothing was run`);
      return skip("skipped: job switch unreadable");
    }
    if (decision.mode === "off") return skip("mode=off skipped");
    if (decision.mode === "dry-run" && !supportsDryRun) {
      log(`[${name}] SKIPPED: the switch is dry-run and this job has no dry-run`);
      return skip("skipped: switch is dry-run, job has no dry-run");
    }
    return { run: true, mode: decision.mode };
  }

  steps.push({
    name: "return-recovery",
    everyMs: 0,
    async run({ log }) {
      const g = await gate("return-recovery", "live", false, log);
      if (!g.run) return g.result;
      const r = await jobs.runReturnRecovery();
      return { summary: `checked=${r.checked} completed=${r.completed} pending=${r.pending}` };
    },
  });

  // With a switch resolver the expiry and handoff steps are always listed: a row can turn them on even
  // when the environment says off.
  if (expiryMode !== "off" || resolveSwitch) {
    steps.push({
      name: REQUEST_EXPIRY_JOB,
      everyMs: 0,
      async run({ now, state, log }) {
        const g = await gate(REQUEST_EXPIRY_JOB, expiryMode, true, log);
        if (!g.run) return g.result;
        const mode = g.mode;
        const result = await jobs.runExpirySweep(buildExpirySweepOptions(mode, reminders, now));
        let nextState: Record<string, unknown> | undefined;
        if (mode === "dry-run") {
          const lines = result.candidates
            .filter((c) => c.action === "expire")
            .map(
              (c) =>
                `[request-expiry] DRY-RUN would expire request ${c.requestId} ("${short(c.itemName, 40)}") — cutoff ${c.cutoff.toISOString()}`,
            );
          const { fresh, state: stored } = newDryRunLines(state, lines);
          fresh.forEach(log);
          nextState = stored;
        }
        return {
          summary:
            `mode=${mode} reminders=${reminders ? "on" : "off"} expired=${result.expiredCount} ` +
            `reminded=${result.remindedCount} failed=${result.failedCount} ` +
            `wouldExpire=${mode === "dry-run" ? result.candidates.filter((c) => c.action === "expire").length : 0}`,
          state: nextState,
        };
      },
    });
  }

  if (handoffMode !== "off" || resolveSwitch) {
    steps.push({
      name: "handoff-deadlines",
      everyMs: 0,
      async run({ state, log }) {
        const g = await gate("handoff-deadlines", handoffMode, true, log);
        if (!g.run) return g.result;
        const mode = g.mode;
        const lines: string[] = [];
        const result = await jobs.runHandoffSweep(mode, (line) => lines.push(line));
        let nextState: Record<string, unknown> | undefined;
        if (mode === "dry-run") {
          const { fresh, state: stored } = newDryRunLines(state, lines);
          fresh.forEach(log);
          nextState = stored;
        } else {
          lines.forEach(log);
        }
        return {
          summary:
            `mode=${mode} candidates=${result.candidates.length} depositCancelled=${result.depositExpiredCount}`,
          state: nextState,
        };
      },
    });
  }

  // Releases the rental earnings that are due (and completes the borrows and rentals whose claims were all decided). Also run by the
  // API server's timer, which records itself as timer:earnings-release; each payout is claimed, so the two cannot pay twice.
  steps.push({
    name: "earnings-release",
    everyMs: 0,
    async run({ log }) {
      const g = await gate("earnings-release", "live", false, log);
      if (!g.run) return g.result;
      const r = await jobs.runEarningsRelease();
      return { summary: `found=${r.found} released=${r.released}` };
    },
  });

  // The Return PIN's 48-hour timer: refunds the deposit of a return whose owner neither confirmed it nor opened a claim within 48 hours of the PIN
  // being typed (return-pin.ts). Only this script runs it. Every refund is done under one lock per request with one Stripe key, never for a
  // request with a claim open, and a failed refund stays open and fails the run (so the job alerts email support). It does not read RETURN_PIN:
  // a return already waiting is finished whatever that switch says. There is no dry run, so a dry-run switch skips it.
  steps.push({
    name: "return-pin-release",
    everyMs: 0,
    async run({ log }) {
      const g = await gate("return-pin-release", "live", false, log);
      if (!g.run) return g.result;
      const r = await jobs.runReturnPinRelease("live", log);
      return { summary: `checked=${r.checked} refunded=${r.released} skipped=${r.skipped}` };
    },
  });

  // The four jobs that send people a message or settle a deadline: reminders to pay a deposit, the notice that the deposit button is open,
  // the reminder to answer a claim, and the decline of extension requests nobody answered. The API server's timers run them too (recorded as
  // timer:<job>); every message is claimed in the database, so whichever gets there first sends it and the other sends nothing. They only
  // look at requests inside their own time window, so the first run sends nothing about old requests.
  const messageStep = (name: string, everyMs: number, run: () => Promise<string>) =>
    steps.push({
      name,
      everyMs,
      async run({ log }) {
        const g = await gate(name, "live", false, log);
        if (!g.run) return g.result;
        return { summary: await run() };
      },
    });
  messageStep("deposit-payment-reminders", DEPOSIT_PAYMENT_REMINDER_STEP_EVERY_MS, async () => `reminded=${await jobs.runDepositPaymentReminders()}`);
  messageStep("deposit-open-notifications", DEPOSIT_OPEN_STEP_EVERY_MS, async () => `notified=${await jobs.runDepositOpenNotifications()}`);
  messageStep("claim-response-reminders", CLAIM_RESPONSE_REMINDER_STEP_EVERY_MS, async () => `reminded=${await jobs.runClaimResponseReminders()}`);
  messageStep("extension-expiry", EXTENSION_EXPIRY_STEP_EVERY_MS, async () => `declined=${(await jobs.runExtensionExpiry()).declined}`);

  steps.push({
    name: "overdue-reminders",
    everyMs: OVERDUE_REMINDER_EVERY_MS,
    async run({ log }) {
      const g = await gate("overdue-reminders", "live", false, log);
      if (!g.run) return g.result;
      const r = await jobs.runOverdueReminders();
      return { summary: `remindersCreated=${r.remindersCreated}` };
    },
  });

  steps.push({
    name: "rate-limit-cleanup",
    everyMs: RATE_LIMIT_CLEANUP_EVERY_MS,
    async run({ log }) {
      const g = await gate("rate-limit-cleanup", "live", false, log);
      if (!g.run) return g.result;
      return { summary: `removed=${await deleteExpiredRateLimitRows()}` };
    },
  });

  // Last, so every other step's run is already on record when it looks. Emails support when a money, deadline or deletion job fails
  // 3 times in a row, stops succeeding, or keeps failing on one request or account (job-alerts.ts). A dry-run switch logs and sends nothing.
  if (jobAlerts) {
    steps.push({
      name: JOB_ALERTS_JOB,
      everyMs: 0,
      async run({ now, state, log }) {
        const g = await gate(JOB_ALERTS_JOB, "live", true, log);
        if (!g.run) return g.result;
        const r = await runJobAlertMonitor({ ...jobAlerts, now, env, state, log, dryRun: g.mode !== "live", resolveSwitch: resolveSwitch ? async (name, envMode) => resolveSwitch(name, envMode) : undefined });
        return {
          summary: `mode=${g.mode} open=${Object.keys(r.state.open).length} active=${r.active} started=${r.opened.length} fixed=${r.fixed.length} emailsSent=${r.emailsSent} emailsFailed=${r.emailsFailed}`,
          // A dry run leaves the saved state alone, so a later live run still reports what it found.
          state: g.mode === "live" ? (r.state as unknown as Record<string, unknown>) : undefined,
        };
      },
    });
  }

  return steps;
}

function buildReportOnlySteps(jobs: ScheduledJobRunners): JobStep[] {
  return [
    {
      name: "request-expiry",
      everyMs: 0,
      async run({ now, log }) {
        // Full dryRun, not expireDryRun: no reminder may be sent either.
        const result = await jobs.runExpirySweep({ now, dryRun: true, maxCutoffAgeMs: EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS });
        for (const c of result.candidates) {
          const verb = c.action === "expire" ? "expire" : "remind (4h reminder)";
          log(`[request-expiry] REPORT would ${verb} request ${c.requestId} ("${short(c.itemName, 40)}") — cutoff ${c.cutoff.toISOString()}`);
        }
        const wouldExpire = result.candidates.filter((c) => c.action === "expire").length;
        return { summary: `report only: wouldExpire=${wouldExpire} wouldRemind=${result.candidates.length - wouldExpire}` };
      },
    },
    {
      name: "handoff-deadlines",
      everyMs: 0,
      async run({ log }) {
        const result = await jobs.runHandoffSweep("dry-run", log);
        return { summary: `report only: candidates=${result.candidates.length}` };
      },
    },
  ];
}

/** Dry runs leave no trace: no lock, no scheduled_job_runs rows, no gating. */
export function createMemoryJobStore(): JobStore {
  return {
    acquireLock: async () => ({ release: async () => {} }),
    load: async () => null,
    markStarted: async () => {},
    markFinished: async () => {},
    recordSkip: async () => 0,
  };
}

// ── Postgres-backed store ───────────────────────────────────────────────────────

interface PgQueryResult {
  rows: any[];
  rowCount: number | null;
}
interface PgClientLike {
  query(text: string, values?: unknown[]): Promise<PgQueryResult>;
  release(): void;
}
export interface PgPoolLike {
  query(text: string, values?: unknown[]): Promise<PgQueryResult>;
  connect(): Promise<PgClientLike>;
}

export function createPgJobStore(pool: PgPoolLike): JobStore {
  return {
    async acquireLock() {
      // Session-level lock on a dedicated connection: it is released explicitly below, and
      // by Postgres itself if this process dies or is killed.
      const client = await pool.connect();
      try {
        const { rows } = await client.query("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [LOCK_NAME]);
        if (rows[0]?.ok !== true) {
          client.release();
          return null;
        }
      } catch (err) {
        client.release();
        throw err;
      }
      return {
        async release() {
          try {
            await client.query("SELECT pg_advisory_unlock(hashtext($1))", [LOCK_NAME]);
          } finally {
            client.release();
          }
        },
      };
    },
    async load(name) {
      const { rows } = await pool.query(
        "SELECT last_success_at, state FROM scheduled_job_runs WHERE job_name = $1",
        [name],
      );
      if (!rows[0]) return null;
      return {
        lastSuccessAt: rows[0].last_success_at ? new Date(rows[0].last_success_at) : null,
        state: rows[0].state ?? {},
      };
    },
    async markStarted(name, now) {
      await pool.query(
        `INSERT INTO scheduled_job_runs (job_name, last_started_at, last_status, run_count)
         VALUES ($1, $2::timestamptz, 'running', 1)
         ON CONFLICT (job_name) DO UPDATE
           SET last_started_at = $2::timestamptz, last_status = 'running',
               run_count = scheduled_job_runs.run_count + 1`,
        [name, now],
      );
    },
    async markFinished(name, { ok, skipped, error, state, now }) {
      await pool.query(
        `UPDATE scheduled_job_runs
            SET last_status = $2::text,
                last_error = $3::text,
                last_success_at = CASE WHEN $2::text = 'ok' THEN $4::timestamptz ELSE last_success_at END,
                state = COALESCE($5::jsonb, state)
          WHERE job_name = $1`,
        [name, skipped ? "skipped" : ok ? "ok" : "failed", error ?? null, now, state === undefined ? null : JSON.stringify(state)],
      );
    },
    async recordSkip(now) {
      const { rows } = await pool.query(
        `INSERT INTO scheduled_job_runs (job_name, skipped_count, last_skipped_at)
         VALUES ('_runner', 1, $1::timestamptz)
         ON CONFLICT (job_name) DO UPDATE
           SET skipped_count = scheduled_job_runs.skipped_count + 1, last_skipped_at = $1::timestamptz
         RETURNING skipped_count`,
        [now],
      );
      return Number(rows[0]?.skipped_count ?? 0);
    },
  };
}

// ── Entry point ─────────────────────────────────────────────────────────────────

/** Returns the process exit code. */
export async function main(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv.slice(2),
): Promise<number> {
  let invocation: InvocationMode;
  try {
    invocation = parseInvocation(argv);
  } catch (err) {
    console.error(`[scheduled-jobs] ${errorMessage(err)}`);
    return 1;
  }
  const reportOnly = invocation === "dry-run";

  try {
    if (jobsOnlyMode(env) !== "jobs") {
      console.error(
        "[scheduled-jobs] FATAL: JOBS_ONLY is not true. This script runs only in the jobs project (locally: JOBS_ONLY=true pnpm jobs:run).",
      );
      return 1;
    }
  } catch (err) {
    console.error(`[scheduled-jobs] FATAL: ${errorMessage(err)}`);
    return 1;
  }
  allowScheduledJobsProcess();

  // Checked before anything that reads them: importing the database module reads the connection string.
  const missing = findMissingSecrets(env, { reportOnly });
  if (missing.length > 0) {
    console.error(
      `[scheduled-jobs] FATAL: missing required secret(s): ${missing.join(", ")}. ` +
        "Add them to this Scheduled Deployment's own secrets (they are not inherited from the API server's list).",
    );
    return 1;
  }

  const database = resolveJobsDatabase(env);
  if (!database.ok) {
    console.error(`[scheduled-jobs] FATAL: ${database.problem} Nothing was run.`);
    return 1;
  }
  console.log(`[scheduled-jobs] database: host ${database.host}, name ${database.name}`);
  // Everything below reads DATABASE_URL. In this process only, it becomes the checked one; whatever it held is never used.
  env.DATABASE_URL = database.url;
  process.env.DATABASE_URL = database.url;

  if (reportOnly) {
    console.log(
      `[scheduled-jobs] DRY RUN against database host ${databaseHost(env)}: report only — no lock, no ` +
        "bookkeeping writes, no reminders, no Stripe, no cleanup. Use `pnpm jobs:run:live` for a real run.",
    );
  } else if (invocation === "live") {
    console.error(liveWarning(env));
    await new Promise((resolve) => setTimeout(resolve, LIVE_WARNING_DELAY_MS));
  }

  const watchdog = setTimeout(() => {
    console.error(`[scheduled-jobs] FATAL: run exceeded ${RUN_TIMEOUT_MS / 1000}s; exiting so the advisory lock is released.`);
    process.exit(1);
  }, RUN_TIMEOUT_MS);

  try {
    // Imported here, after the checks: these load the database module, which connects to DATABASE_URL.
    const { pool } = await import("@workspace/db");
    // Before the routes are loaded, so nothing at all has run against a database the main app has not prepared.
    const missingSchema = await findMissingSchema((text, params) => pool.query(text, params as unknown[]));
    if (missingSchema.length > 0) {
      console.error(
        `[scheduled-jobs] FATAL: the database is missing ${missingSchema.join(", ")}. Nothing was run. ` +
          "Publish the main app (it creates them at startup), then run the jobs again.",
      );
      return 1;
    }
    const [{ registerRoutes }, { default: express }, { jobAlertDeps }] = await Promise.all([
      import("../routes/routes"),
      import("express"),
      import("../job-alert-checks"),
    ]);

    let jobs: ScheduledJobRunners | undefined;
    registerRoutes(express(), { startBackgroundJobs: false, onScheduledJobs: (j) => (jobs = j) });
    if (!jobs) throw new Error("registerRoutes did not provide the scheduled job runners");

    const steps = buildSteps(
      jobs,
      env,
      async () => {
        const result = await pool.query("DELETE FROM rate_limit_store WHERE reset_time < NOW()");
        return result.rowCount ?? 0;
      },
      {
        reportOnly,
        resolveSwitch: (name, envMode) =>
          resolveJobSwitch(name, envMode, (text, params) => pool.query(text, params as unknown[])),
        jobAlerts: jobAlertDeps(jobs, (text, params) => pool.query(text, params as unknown[]), env),
      },
    );
    const store = reportOnly ? createMemoryJobStore() : createPgJobStore(pool as unknown as PgPoolLike);
    const report = await runScheduledJobs({ steps, store });
    // Optional dead-man's-switch ping (HEARTBEAT_URL, heartbeat.ts): only after a real, clean run.
    await heartbeatAfterRun(report, { reportOnly, env });
    return report.exitCode;
  } finally {
    clearTimeout(watchdog);
  }
}

/**
 * True only when this file is the process entry point AND is named like the script. The name check
 * matters: when another entry (dist/index.mjs, the API server) bundles this module, import.meta.url
 * is that bundle's URL and equals process.argv[1], which would otherwise run main() inside the server.
 */
export function isScheduledJobsEntryPoint(metaUrl: string, argv1: string | undefined): boolean {
  if (!argv1) return false;
  if (!/(^|[\\/])run-scheduled-jobs\.(ts|mjs|js)$/.test(argv1)) return false;
  return metaUrl === pathToFileURL(argv1).href;
}

if (isScheduledJobsEntryPoint(import.meta.url, process.argv[1])) {
  // Which time zone rules this run uses, as the API server logs at boot: the deadlines it acts on depend on them.
  console.log(timeZoneBootLine());
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error("[scheduled-jobs] FATAL:", err);
      process.exit(1);
    },
  );
}
