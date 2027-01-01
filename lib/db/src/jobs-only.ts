// The safety lock of the separate jobs project, which holds the production DATABASE_URL (full rights) only to run the scheduled script.
// There JOBS_ONLY=true: the app does not start, no migration or schema push runs, and nothing but the scheduled script may use the database.
//
//   JOBS_ONLY unset or "false"  the main app, exactly as always
//   JOBS_ONLY "true"            the jobs project
//   anything else               refuse: a typo must never leave the jobs project unlocked
//
// scripts/post-merge.sh repeats the same rule in bash. This file opens no connection, so drizzle.config.ts can import it.

export type RunMode = "app" | "jobs";

export class JobsOnlyError extends Error {
  override name = "JobsOnlyError";
}

export function jobsOnlyMode(env: NodeJS.ProcessEnv = process.env): RunMode {
  const raw = env.JOBS_ONLY;
  if (raw === undefined) return "app";
  const value = raw.trim().toLowerCase();
  if (value === "false") return "app";
  if (value === "true") return "jobs";
  throw new JobsOnlyError(
    `JOBS_ONLY is set to ${JSON.stringify(raw)}, which is neither "true" nor "false". Refusing to run: ` +
      "set it to true in the jobs project, and remove it (or set false) in the main app.",
  );
}

/** Throws in the jobs project (and on a mistyped JOBS_ONLY). For everything only the main app may do. */
export function assertNotJobsOnly(action: string, env: NodeJS.ProcessEnv = process.env): void {
  if (jobsOnlyMode(env) === "jobs") {
    throw new JobsOnlyError(`JOBS_ONLY=true: refusing to ${action}. In the jobs project only the scheduled jobs script may run.`);
  }
}

// On globalThis so that a second copy of this module (a bundle, a test loader) sees the same mark.
const SCHEDULED_SCRIPT = Symbol.for("shareswap.scheduled-jobs-process");

/** Called by the scheduled script, and nothing else, before it loads the database. */
export function allowScheduledJobsProcess(): void {
  (globalThis as Record<symbol, unknown>)[SCHEDULED_SCRIPT] = true;
}

/** Checked when the database module loads: in the jobs project only the scheduled script gets a connection. */
export function assertDatabaseAccessAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if ((globalThis as Record<symbol, unknown>)[SCHEDULED_SCRIPT] === true) jobsOnlyMode(env);
  else assertNotJobsOnly("open the database", env);
}
