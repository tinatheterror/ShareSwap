import { findStalledDeletions } from "./account-deletion/service";
import { jobAlertEmail, STUCK_AFTER_MS, type MonitorDeps, type RecordChecks } from "./job-alerts";
import { sendAlertSummaryEmail } from "./mail";
import { findStrandedHeldPayouts } from "./rental-payout-service";
import { findStuckReturnReleases } from "./return-recovery-service";
import { findStuckReturnPinRefunds } from "./return-pin";
import { EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS } from "./scheduled-job-options";
import type { ScheduledJobRunners } from "./routes/routes";

// The real lookups behind the job alert monitor (job-alerts.ts), kept apart so the monitor itself needs no database in its tests.
// Every one only reads: the handoff and expiry lookups are their sweeps run as full dry runs, which change nothing and send nothing.

export function buildRecordChecks(jobs: Pick<ScheduledJobRunners, "runHandoffSweep" | "runExpirySweep">): RecordChecks {
  const tooOld = (now: Date) => new Date(now.getTime() - STUCK_AFTER_MS);
  return {
    returns: async (now) => (await findStuckReturnReleases(tooOld(now))).map((r) => ({ id: r.requestId, since: r.since })),
    deletions: async (now) => (await findStalledDeletions(now)).map((d) => ({ id: d.userId, since: d.dueAt })),
    earnings: async (now) => (await findStrandedHeldPayouts({ now })).map((p) => ({ id: p.requestId, since: null })),
    handoffs: async (now) => {
      const result = await jobs.runHandoffSweep("dry-run", () => {});
      return result.candidates.filter((c) => c.deadline <= tooOld(now)).map((c) => ({ id: c.requestId, since: new Date(c.deadline) }));
    },
    pinRefunds: async (now) => (await findStuckReturnPinRefunds(tooOld(now))).map((r) => ({ id: r.requestId, since: r.since })),
    expiries: async (now) => {
      const result = await jobs.runExpirySweep({ now, dryRun: true, maxCutoffAgeMs: EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS });
      return result.candidates.filter((c) => c.action === "expire" && c.cutoff <= tooOld(now)).map((c) => ({ id: c.requestId, since: new Date(c.cutoff) }));
    },
  };
}

/** What the scheduled script gives the monitor. Mails the support inbox (JOB_ALERT_EMAIL, default support@shareswap.app). */
export function jobAlertDeps(
  jobs: Pick<ScheduledJobRunners, "runHandoffSweep" | "runExpirySweep">,
  query: MonitorDeps["query"],
  env: NodeJS.ProcessEnv = process.env,
): Pick<MonitorDeps, "query" | "checks" | "send"> {
  return {
    query,
    checks: buildRecordChecks(jobs),
    send: (email) => sendAlertSummaryEmail(jobAlertEmail(env), email),
  };
}
