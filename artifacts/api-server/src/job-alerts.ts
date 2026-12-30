import { ACCOUNT_DELETION_JOB, HANDOFF_DEADLINES_JOB, REQUEST_EXPIRY_JOB, RETURN_PIN_RELEASE_JOB, resolveAccountDeletionEnvMode, resolveJobSwitch, timerRunName, type SwitchDecision, type SwitchQuery } from "./job-switches";
import { resolveJobMode, type JobMode } from "./scheduled-job-options";

// Emails support when a job that moves money, enforces a deadline or deletes data stops doing its work.
//
// It extends the sweep watchdog (sweep-watchdog.ts, which tells the in-app admins about a sweep silent for 24 hours) in two ways:
// it watches more jobs, much sooner, and it looks at the individual requests and accounts a job keeps failing on even when the job
// itself reports "ok". It runs as a step of the scheduled script (scripts/run-scheduled-jobs.ts), not in the API server, so it still
// works while the server is asleep. HEARTBEAT_URL (heartbeat.ts) tells the owner when the script itself stops.
//
// Problems it reports:
//   failing  a watched job's last runs failed (3 in a row)
//   stale    a watched job that is switched live has not succeeded for longer than it should (a few minutes for the per-minute jobs)
//   stuck    one request or account the job should have finished more than 24 hours ago (a return release, a deletion, held rental
//            earnings, a handoff deadline, a request expiry)
//
// Email rules: one email when a problem starts and one when it is fixed, never one per run. The state (which problems are open) is
// kept by the runner in scheduled_job_runs.state of the "job-alerts" step. If an email cannot be sent the problem is not marked as
// reported, so the next pass tries again. Emails carry record ids and job names only: no names, addresses or error text (the error
// is in scheduled_job_runs.last_error, and the email says how to read it).

export const JOB_ALERTS_JOB = "job-alerts";
export const DEFAULT_ALERT_EMAIL = "support@shareswap.app";
/** A job whose last 3 recorded runs failed is "failing". Counted from what the monitor sees, so a very slow monitor can undercount, never overcount. */
export const FAILING_AFTER_RUNS = 3;
/** One request or account that should have been finished this long ago is "stuck". */
export const STUCK_AFTER_MS = 24 * 3_600_000;
/** The per-record checks run a few queries, so they run at most this often. */
export const RECORD_CHECK_EVERY_MS = 10 * 60_000;
const MAX_LISTED = 30;

export const jobAlertEmail = (env: NodeJS.ProcessEnv = process.env) => env.JOB_ALERT_EMAIL?.trim() || DEFAULT_ALERT_EMAIL;

export interface WatchedJob {
  job: string;
  label: string;
  /** scheduled_job_runs rows whose runs count for this job: the scheduled script's step and the API server's timer. */
  runNames: string[];
  /** What no job_switches row falls back to. Only a live job is watched. */
  envMode: JobMode;
  /** How long without a success is too long. */
  staleAfterMs: number;
}

const MINUTES = 60_000;

export function watchedJobs(env: NodeJS.ProcessEnv = process.env): WatchedJob[] {
  const both = (job: string) => [job, timerRunName(job)];
  return [
    { job: "return-recovery", label: "Return recovery", runNames: both("return-recovery"), envMode: "live", staleAfterMs: 15 * MINUTES },
    // The Return PIN's 48-hour timer runs only in the script. It reads no RETURN_PIN switch: a return already waiting is always finished.
    { job: RETURN_PIN_RELEASE_JOB, label: "Return PIN refunds", runNames: [RETURN_PIN_RELEASE_JOB], envMode: "live", staleAfterMs: 15 * MINUTES },
    { job: "earnings-release", label: "Rental earnings release", runNames: both("earnings-release"), envMode: "live", staleAfterMs: 15 * MINUTES },
    { job: HANDOFF_DEADLINES_JOB, label: "Handoff sweep", runNames: both(HANDOFF_DEADLINES_JOB), envMode: resolveJobMode(env.SCHEDULED_JOBS_HANDOFF_MODE), staleAfterMs: 15 * MINUTES },
    // The API server's timer never expires anything, so only the script's own row counts.
    { job: REQUEST_EXPIRY_JOB, label: "Request expiry", runNames: [REQUEST_EXPIRY_JOB], envMode: resolveJobMode(env.SCHEDULED_JOBS_EXPIRY_MODE), staleAfterMs: 15 * MINUTES },
    // The message jobs: the script's steps run every 5 or 10 minutes, so a few runs missing is already late.
    { job: "deposit-payment-reminders", label: "Deposit payment reminders", runNames: both("deposit-payment-reminders"), envMode: "live", staleAfterMs: 25 * MINUTES },
    { job: "deposit-open-notifications", label: "Deposit-open notifications", runNames: both("deposit-open-notifications"), envMode: "live", staleAfterMs: 35 * MINUTES },
    { job: "claim-response-reminders", label: "Claim response reminders", runNames: both("claim-response-reminders"), envMode: "live", staleAfterMs: 35 * MINUTES },
    { job: "extension-expiry", label: "Extension expiry", runNames: both("extension-expiry"), envMode: "live", staleAfterMs: 25 * MINUTES },
    // Off unless switched on; the script's step runs every 15 minutes, the server's timer every hour.
    { job: ACCOUNT_DELETION_JOB, label: "Account deletion", runNames: both(ACCOUNT_DELETION_JOB), envMode: resolveAccountDeletionEnvMode(env.ACCOUNT_DELETION_FINALIZE_MODE), staleAfterMs: 2 * 3_600_000 },
  ];
}

// ── Problems ────────────────────────────────────────────────────────────────────

export type ProblemKind = "failing" | "stale" | "stuck";

export interface Problem {
  key: string;
  kind: ProblemKind;
  title: string;
  since: Date;
  what: string;
  todo: string;
}

interface OpenProblem {
  key: string;
  title: string;
  since: string;
  openedAt: string;
}

interface JobTrack {
  streak: number;
  lastStatus?: string;
  seenStartedAt?: string;
  seenRuns?: Record<string, number>;
  failingSince?: string;
  firstSeenAt?: string;
}

export interface MonitorState {
  jobs: Record<string, JobTrack>;
  /** When each stuck record was first seen, for records the check cannot date itself. */
  records: Record<string, { firstSeenAt: string }>;
  /** The stuck-record problems of the last check, kept between the runs that skip the check. */
  recordProblems?: { key: string; title: string; since: string; what: string; todo: string }[];
  recordsCheckedAt?: string;
  open: Record<string, OpenProblem>;
}

export const emptyState = (): MonitorState => ({ jobs: {}, records: {}, open: {} });

function readState(raw: Record<string, unknown> | undefined): MonitorState {
  const base = emptyState();
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Partial<MonitorState>;
  return {
    jobs: r.jobs && typeof r.jobs === "object" ? r.jobs : base.jobs,
    records: r.records && typeof r.records === "object" ? r.records : base.records,
    recordProblems: Array.isArray(r.recordProblems) ? r.recordProblems : undefined,
    recordsCheckedAt: typeof r.recordsCheckedAt === "string" ? r.recordsCheckedAt : undefined,
    open: r.open && typeof r.open === "object" ? r.open : base.open,
  };
}

export interface StuckRecord {
  id: number;
  /** When it should have been finished, if the database says; otherwise the monitor uses the time it first saw it. */
  since: Date | null;
}

export interface RecordChecks {
  /** Deposit releases of returns that have been pending a long time. */
  returns: (now: Date) => Promise<StuckRecord[]>;
  /** Accounts past their 14 days with nothing blocking them. */
  deletions: (now: Date) => Promise<StuckRecord[]>;
  /** Rental earnings held past their hold date. */
  earnings: (now: Date) => Promise<StuckRecord[]>;
  /** Requests past a handoff deadline the sweep has not acted on. */
  handoffs: (now: Date) => Promise<StuckRecord[]>;
  /** Requests past their expiry cutoff the sweep has not expired. */
  expiries: (now: Date) => Promise<StuckRecord[]>;
  /** Return PIN returns whose 48 hours are long over, with no claim open, and the deposit still not refunded. */
  pinRefunds: (now: Date) => Promise<StuckRecord[]>;
}

export interface MonitorDeps {
  now: Date;
  env?: NodeJS.ProcessEnv;
  /** The runner's saved state of this step. */
  state?: Record<string, unknown>;
  query: SwitchQuery;
  resolveSwitch?: (job: string, envMode: JobMode, query?: SwitchQuery) => Promise<SwitchDecision>;
  checks: RecordChecks;
  /** Sends one email; resolves true when it was sent. Never throws. */
  send: (email: { subject: string; heading: string; lines: string[]; footer: string[] }) => Promise<boolean>;
  /** Evaluate and log, but send nothing and open or close nothing. */
  dryRun?: boolean;
  log?: (line: string) => void;
}

export interface MonitorResult {
  state: MonitorState;
  active: number;
  opened: string[];
  fixed: string[];
  emailsSent: number;
  emailsFailed: number;
}

const utc = (date: Date) => `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
const sqlFor = (job: string) => `select job_name, last_status, last_started_at, last_success_at, last_error from scheduled_job_runs where job_name in ('${job}', 'timer:${job}');`;

// ── What each problem says ──────────────────────────────────────────────────────

const failingProblem = (w: WatchedJob, since: Date, runs: number): Problem => ({
  key: `failing:${w.job}`,
  kind: "failing",
  title: `${w.label} is failing`,
  since,
  what: `${w.label} failed its last ${runs} runs in a row.`,
  todo: `In Replit, open the Production database and run: ${sqlFor(w.job)} Read last_error, then look in the deployment log for lines starting with [${w.job}] around that time. It retries by itself, so if the cause is outside our code (Stripe, Apple, RevenueCat or the database being unreachable) it recovers when that does, and you will get a "fixed" email.`,
});

const staleProblem = (w: WatchedJob, since: Date, never: boolean): Problem => ({
  key: `stale:${w.job}`,
  kind: "stale",
  title: `${w.label} has not run`,
  since,
  what: never ? `${w.label} is switched on but has no successful run on record.` : `${w.label} is switched on but has not succeeded since ${utc(since)} (it should succeed every few minutes).`,
  todo: `Check that the Scheduled Deployment is running (Replit, Deployments, its logs) and that its last run did not stop early. Then run: ${sqlFor(w.job)} If the script itself has stopped, your HEARTBEAT_URL monitor will also have told you.`,
});

const STUCK: Record<keyof RecordChecks, { label: string; what: (id: number, since: Date) => string; todo: string }> = {
  returns: {
    label: "Return release",
    what: (id, since) => `The deposit release for the return on request #${id} has been pending since ${utc(since)}.`,
    todo: "Search the deployment log for '[return-recovery]' and the request number to see why it stays pending (usually Stripe). The deposit stays held until it completes.",
  },
  deletions: {
    label: "Account deletion",
    what: (id, since) => `Account #${id} passed its 14-day deletion date on ${utc(since)} and nothing blocks it, but it is not deleted.`,
    todo: "Search the deployment log for '[account-deletion] could not delete user' and the account number. The usual causes are Apple or RevenueCat being unreachable (retried every run) or a missing secret.",
  },
  earnings: {
    label: "Rental earnings",
    what: (id, since) => `Held rental earnings on request #${id} should have been released, and have been waiting since at least ${utc(since)}.`,
    todo: "Search the deployment log for '[earnings-release]' and the request number. The owner is not paid until it releases.",
  },
  handoffs: {
    label: "Handoff deadline",
    what: (id, since) => `Request #${id} passed its handoff deadline on ${utc(since)} and the sweep has not acted on it.`,
    todo: "Check the Handoff sweep is live and succeeding (see the job alerts above or run the scheduled_job_runs query), then search the log for '[handoff-deadlines]' and the request number.",
  },
  pinRefunds: {
    label: "Return PIN refund",
    what: (id, since) => `The deposit of the return on request #${id} should have been refunded after 48 hours (due ${utc(since)}) and has not been.`,
    todo: "Search the deployment log for '[return-pin]' and the request number to see why the refund fails (usually Stripe). The return stays open and is retried every minute; an admin can also use Complete on the Transactions page.",
  },
  expiries: {
    label: "Request expiry",
    what: (id, since) => `Request #${id} passed its expiry cutoff on ${utc(since)} and has not been expired.`,
    todo: "Check Request expiry is live and succeeding, then search the log for '[request-expiry]' and the request number. Its payment hold stays in place until it expires.",
  },
};

// ── The monitor ─────────────────────────────────────────────────────────────────

/**
 * One pass. Reads the run bookkeeping and the stuck records, decides which problems exist, and emails the ones that just started or
 * were just fixed. Pure apart from the injected query, checks and send.
 */
export async function runJobAlertMonitor(deps: MonitorDeps): Promise<MonitorResult> {
  const now = deps.now;
  const env = deps.env ?? process.env;
  const log = deps.log ?? console.log;
  const resolveSwitch = deps.resolveSwitch ?? resolveJobSwitch;
  const state = readState(deps.state);
  const active = new Map<string, Problem>();
  // A job whose state could not be read says nothing either way: its open problems stay open.
  const unknownJobs = new Set<string>();
  const liveJobs = new Set<string>();

  for (const watched of watchedJobs(env)) {
    try {
      const decision = await resolveSwitch(watched.job, watched.envMode, deps.query);
      if (!decision.ok) {
        unknownJobs.add(watched.job);
        continue;
      }
      if (decision.mode !== "live") {
        delete state.jobs[watched.job];
        continue;
      }
      liveJobs.add(watched.job);

      const track: JobTrack = state.jobs[watched.job] ?? { streak: 0 };
      state.jobs[watched.job] = track;
      track.firstSeenAt ??= now.toISOString();

      const { rows } = await deps.query(
        "SELECT job_name, last_status, last_started_at, last_success_at, run_count FROM scheduled_job_runs WHERE job_name = ANY($1)",
        [watched.runNames],
      );
      let lastSuccess: Date | null = null;
      let latest: { name: string; status: string; startedAt: Date; runs: number } | null = null;
      for (const row of rows) {
        if (row.last_success_at) {
          const at = new Date(row.last_success_at);
          if (!lastSuccess || at > lastSuccess) lastSuccess = at;
        }
        if (row.last_started_at) {
          const startedAt = new Date(row.last_started_at);
          if (!latest || startedAt > latest.startedAt) latest = { name: row.job_name, status: String(row.last_status ?? ""), startedAt, runs: Number(row.run_count ?? 0) };
        }
      }

      // Failing: count the failed runs seen since the last look. A skipped run changes nothing.
      if (latest && (!track.seenStartedAt || latest.startedAt.getTime() > new Date(track.seenStartedAt).getTime())) {
        if (latest.status === "failed") {
          const before = track.seenRuns?.[latest.name];
          const newRuns = before === undefined ? 1 : Math.max(1, latest.runs - before);
          if (track.lastStatus === "failed") track.streak += newRuns;
          else {
            track.streak = 1;
            track.failingSince = latest.startedAt.toISOString();
          }
          track.lastStatus = "failed";
        } else if (latest.status === "ok") {
          track.streak = 0;
          track.lastStatus = "ok";
          delete track.failingSince;
        }
        // A run still marked "running" is looked at again next time, when it has finished.
        if (latest.status === "failed" || latest.status === "ok" || latest.status === "skipped") {
          track.seenStartedAt = latest.startedAt.toISOString();
          track.seenRuns = { ...(track.seenRuns ?? {}), [latest.name]: latest.runs };
        }
      }
      if (track.streak >= FAILING_AFTER_RUNS) {
        active.set(`failing:${watched.job}`, failingProblem(watched, new Date(track.failingSince ?? now.toISOString()), track.streak));
        continue; // A failing job is also silent; one report is enough.
      }

      // Stale: no success for too long. A job switched live moments ago, or first seen moments ago with no success on record, has had no chance to run.
      let since: Date | null = lastSuccess;
      if (decision.source === "table") {
        const row = await deps.query("SELECT updated_at FROM job_switches WHERE job_name = $1", [watched.job]);
        const switchedAt = row.rows[0]?.updated_at ? new Date(row.rows[0].updated_at) : null;
        if (switchedAt && (!since || switchedAt > since)) since = switchedAt;
      }
      if (!since) since = new Date(track.firstSeenAt);
      if (now.getTime() - since.getTime() > watched.staleAfterMs) active.set(`stale:${watched.job}`, staleProblem(watched, since, !lastSuccess));
    } catch (error) {
      unknownJobs.add(watched.job);
      log(`[job-alerts] could not check ${watched.job}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  // Stuck records: the queries are heavier, so they run every few minutes and the answer is kept in between.
  const lastRecordCheck = state.recordsCheckedAt ? new Date(state.recordsCheckedAt) : null;
  const dueForRecords = !lastRecordCheck || now.getTime() - lastRecordCheck.getTime() >= RECORD_CHECK_EVERY_MS;
  if (dueForRecords) {
    const kinds: (keyof RecordChecks)[] = ["returns", "earnings", ...(liveJobs.has(HANDOFF_DEADLINES_JOB) ? (["handoffs"] as const) : []), ...(liveJobs.has(REQUEST_EXPIRY_JOB) ? (["expiries"] as const) : []), ...(liveJobs.has(ACCOUNT_DELETION_JOB) ? (["deletions"] as const) : []), ...(liveJobs.has(RETURN_PIN_RELEASE_JOB) ? (["pinRefunds"] as const) : [])];
    const found: NonNullable<MonitorState["recordProblems"]> = [];
    const failedKinds = new Set<string>();
    const seenKeys = new Set<string>();
    for (const kind of kinds) {
      try {
        for (const record of await deps.checks[kind](now)) {
          const key = `stuck:${kind}:${record.id}`;
          seenKeys.add(key);
          state.records[key] ??= { firstSeenAt: now.toISOString() };
          const since = record.since ?? new Date(state.records[key].firstSeenAt);
          if (now.getTime() - since.getTime() >= STUCK_AFTER_MS) {
            found.push({ key, title: `${STUCK[kind].label} #${record.id} is stuck`, since: since.toISOString(), what: STUCK[kind].what(record.id, since), todo: STUCK[kind].todo });
          }
        }
      } catch (error) {
        failedKinds.add(kind);
        log(`[job-alerts] could not check stuck ${kind}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    // A check that failed keeps what it said last time; a record no longer found is forgotten.
    const previous = state.recordProblems ?? [];
    for (const p of previous) if (failedKinds.has(p.key.split(":")[1])) found.push(p);
    for (const key of Object.keys(state.records)) if (!seenKeys.has(key) && !failedKinds.has(key.split(":")[1])) delete state.records[key];
    state.recordProblems = found;
    state.recordsCheckedAt = now.toISOString();
  }
  for (const p of state.recordProblems ?? []) active.set(p.key, { key: p.key, kind: "stuck", title: p.title, since: new Date(p.since), what: p.what, todo: p.todo });

  // What changed since the last pass.
  const opened = [...active.values()].filter((p) => !state.open[p.key]);
  const fixed = Object.values(state.open).filter((o) => !active.has(o.key) && !unknownJobs.has(jobOfKey(o.key)));
  const result: MonitorResult = { state, active: active.size, opened: opened.map((p) => p.key), fixed: fixed.map((o) => o.key), emailsSent: 0, emailsFailed: 0 };
  if (deps.dryRun) {
    for (const p of opened) log(`[job-alerts] DRY-RUN would email: ${p.title} since ${utc(p.since)}`);
    for (const o of fixed) log(`[job-alerts] DRY-RUN would email fixed: ${o.title}`);
    return result;
  }

  if (opened.length > 0) {
    const email = problemEmail(opened);
    if (await deps.send(email)) {
      result.emailsSent++;
      for (const p of opened) state.open[p.key] = { key: p.key, title: p.title, since: p.since.toISOString(), openedAt: now.toISOString() };
    } else {
      result.emailsFailed++;
      log("[job-alerts] could not send the problem email; trying again next run");
    }
  }
  if (fixed.length > 0) {
    if (await deps.send(fixedEmail(fixed, now))) {
      result.emailsSent++;
      for (const o of fixed) delete state.open[o.key];
    } else {
      result.emailsFailed++;
      log("[job-alerts] could not send the fixed email; trying again next run");
    }
  }
  return result;
}

/** The job a problem key belongs to, for the keys that belong to a job ("failing:x", "stale:x"); records have none. */
const jobOfKey = (key: string) => (key.startsWith("failing:") || key.startsWith("stale:") ? key.slice(key.indexOf(":") + 1) : "");

// ── The emails ──────────────────────────────────────────────────────────────────

const FOOTER = ["You get one email when a problem starts and one when it is fixed, not one per run. Nothing here contains a name or personal detail, only record numbers."];

export function problemEmail(problems: Problem[]) {
  const shown = problems.slice(0, MAX_LISTED);
  const lines = shown.flatMap((p) => [`${p.title}\nSince: ${utc(p.since)}\nWhat happened: ${p.what}\nWhat to do: ${p.todo}`]);
  if (problems.length > shown.length) lines.push(`…and ${problems.length - shown.length} more.`);
  return {
    subject: problems.length === 1 ? `ShareSwap alert: ${problems[0].title}` : `ShareSwap alert: ${problems.length} problems started`,
    heading: problems.length === 1 ? "A job needs attention" : `${problems.length} jobs need attention`,
    lines,
    footer: FOOTER,
  };
}

export function fixedEmail(fixed: OpenProblem[], now: Date) {
  const shown = fixed.slice(0, MAX_LISTED);
  const lines = shown.map((o) => `${o.title}\nSince: ${utc(new Date(o.since))}\nFixed: no longer reported at ${utc(now)}. If you switched the job off on purpose, that is why.`);
  if (fixed.length > shown.length) lines.push(`…and ${fixed.length - shown.length} more.`);
  return {
    subject: fixed.length === 1 ? `ShareSwap fixed: ${fixed[0].title}` : `ShareSwap fixed: ${fixed.length} problems`,
    heading: fixed.length === 1 ? "A problem is fixed" : `${fixed.length} problems are fixed`,
    lines,
    footer: FOOTER,
  };
}
