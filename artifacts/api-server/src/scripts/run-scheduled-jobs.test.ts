import type { SwitchDecision } from "../job-switches";
import assert from "node:assert/strict";
import test from "node:test";
import { compactNotificationCopy, notificationCopyLimits } from "../notification-copy";
import { HANDOFF_REMINDER_NOTIFICATION_TYPE, handoffReminder } from "../request-expiry-copy";
import {
  DUE_TOLERANCE_MS,
  EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS,
  LOCK_NAME,
  buildExpirySweepOptions,
  buildSteps,
  createMemoryJobStore,
  databaseHost,
  findMissingSecrets,
  isDue,
  liveWarning,
  resolveJobsDatabase,
  newDryRunLines,
  parseInvocation,
  resolveJobMode,
  resolveRemindersEnabled,
  runScheduledJobs,
  type JobStep,
  type JobStore,
} from "./run-scheduled-jobs";
import type { ScheduledJobRunners } from "../routes/routes";


// ── The reminder users get ──────────────────────────────────────────────────────
// Sent to BOTH people on a BORROW/RENT request, once, 4 hours before the late-handoff
// cutoff, only while the request is still ACCEPTED or DEPOSIT_CONFIRMED (nobody has
// confirmed a handoff). Same text is the in-app notification and the push body.
// The item name is in the title (cut at a word boundary, never with an ellipsis); the body
// is fixed wording plus the deadline in the platform time zone. Both the notification list
// and push run through compactNotificationCopy (54-character body), so the stored text must
// already fit it, or the deadline is what gets cut.

test("handoff reminder text", () => {
  assert.equal(HANDOFF_REMINDER_NOTIFICATION_TYPE, "handoff_deadline_reminder");

  assert.deepEqual(handoffReminder("Tent", new Date("2026-10-07T18:30:00Z")), {
    title: "Hand off soon: Tent",
    message: "Enter Pickup PIN by Oct 7, 11:30 AM or it expires.",
  });

  assert.deepEqual(handoffReminder("Makita 18V Cordless Drill", new Date("2026-10-07T03:59:00Z")), {
    title: "Hand off soon: Makita 18V Cordless Drill",
    message: "Enter Pickup PIN by Oct 6, 8:59 PM or it expires.",
  });
});

test("a very long item name is cut at a word, with no ellipsis, and the deadline is untouched", () => {
  const notice = handoffReminder(
    "Vintage Hand-Painted Ceramic Mixing Bowl Set With Wooden Lids And Serving Spoons",
    new Date("2026-10-07T03:59:00Z"),
  );
  // "…Ceramic Mixing Bowl" is exactly 40 characters, the most the title keeps; "Set" would be 44.
  assert.equal(notice.title, "Hand off soon: Vintage Hand-Painted Ceramic Mixing Bowl");
  assert.doesNotMatch(`${notice.title}${notice.message}`, /…|\.\.\./);
  assert.match(notice.message, /Oct 6, 8:59 PM/);
});

test("the reminder reaches users exactly as stored: compaction changes nothing, even on the widest date", () => {
  const names = ["Tent", "Makita 18V Cordless Drill", "x".repeat(120), "Vintage Hand-Painted Ceramic Mixing Bowl Set With Wooden Lids"];
  // Dec 22, 11:59 PM is the longest the formatted deadline gets.
  const dates = [new Date("2026-12-23T07:59:00Z"), new Date("2026-10-07T18:30:00Z"), new Date("2026-02-02T09:05:00Z")];
  for (const name of names) {
    for (const date of dates) {
      const notice = handoffReminder(name, date);
      assert.ok(notice.title.length <= notificationCopyLimits.title, `title fits: ${notice.title}`);
      assert.ok(notice.message.length <= notificationCopyLimits.body, `body fits (${notice.message.length}): ${notice.message}`);
      const delivered = compactNotificationCopy({ ...notice, type: HANDOFF_REMINDER_NOTIFICATION_TYPE });
      assert.equal(delivered.title, notice.title);
      assert.equal(delivered.message, notice.message);
    }
  }
});

// ── Secrets ─────────────────────────────────────────────────────────────────────

test("missing secrets are listed by name only, never by value", () => {
  const secretValue = "postgres://user:hunter2@db.example/prod";
  const missing = findMissingSecrets({ JOBS_DATABASE_URL: secretValue, JOBS_DATABASE_HOST: "db.example" } as NodeJS.ProcessEnv);
  assert.deepEqual(missing, [
    "STRIPE_SECRET_KEY",
    "STRIPE_PUBLISHABLE_KEY",
    "RESEND_API_KEY",
    "EMAIL_FROM",
  ]);
  assert.ok(!JSON.stringify(missing).includes("hunter2"));
});

test("blank values count as missing", () => {
  const base = { JOBS_DATABASE_URL: "x", JOBS_DATABASE_HOST: "h", STRIPE_SECRET_KEY: "s", STRIPE_PUBLISHABLE_KEY: "p", RESEND_API_KEY: "r", EMAIL_FROM: "support@shareswap.app" };
  assert.deepEqual(findMissingSecrets(base as NodeJS.ProcessEnv), []);
  assert.deepEqual(findMissingSecrets({ ...base, RESEND_API_KEY: "   " } as NodeJS.ProcessEnv), ["RESEND_API_KEY"]);
  // DATABASE_URL counts for nothing: the script has settings of its own.
  assert.deepEqual(findMissingSecrets({ DATABASE_URL: "x" } as NodeJS.ProcessEnv), [
    "JOBS_DATABASE_URL",
    "JOBS_DATABASE_HOST",
    "STRIPE_SECRET_KEY",
    "STRIPE_PUBLISHABLE_KEY",
    "RESEND_API_KEY",
    "EMAIL_FROM",
  ]);
});

// ── Switches ────────────────────────────────────────────────────────────────────

test("modes default to dry-run and anything unrecognised is never live", () => {
  assert.equal(resolveJobMode(undefined), "dry-run");
  assert.equal(resolveJobMode(""), "dry-run");
  assert.equal(resolveJobMode("LIVE "), "live");
  assert.equal(resolveJobMode("yes"), "dry-run");
  assert.equal(resolveJobMode("off"), "off");
});

test("expiry reminders default OFF and are switched on separately from expiry", () => {
  for (const off of [undefined, "", "  ", "off", "false", "0", "no", "ON-ish", "enabled", "maybe"]) {
    assert.equal(resolveRemindersEnabled(off), false, `${JSON.stringify(off)} is off`);
  }
  for (const on of ["on", "ON", " on ", "true", "1", "yes"]) {
    assert.equal(resolveRemindersEnabled(on), true, `${JSON.stringify(on)} is on`);
  }
});

test("expiry dry-run passes the reminders choice through and applies the age cutoff", () => {
  const now = new Date("2026-10-06T12:00:00Z");
  assert.deepEqual(buildExpirySweepOptions("dry-run", true, now), {
    now,
    expireDryRun: true,
    reminders: true,
    maxCutoffAgeMs: EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS,
  });
  assert.equal(buildExpirySweepOptions("live", true, now).expireDryRun, false);
  assert.equal(buildExpirySweepOptions("dry-run", false, now).reminders, false);
  assert.equal(EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS, 3 * 24 * 3_600_000);
});

// ── Gating and de-duplication ───────────────────────────────────────────────────

test("slow jobs are gated by their last success, with cron-jitter tolerance", () => {
  const now = new Date("2026-10-06T12:00:00Z");
  const every = 10 * 60_000;
  assert.equal(isDue(null, every, now), true);
  assert.equal(isDue(new Date(now.getTime() - 5 * 60_000), every, now), false);
  assert.equal(isDue(new Date(now.getTime() - every + DUE_TOLERANCE_MS), every, now), true);
  assert.equal(isDue(new Date(now.getTime() - 1), 0, now), true);
});

test("dry-run lines are reported once, then again only if they disappear and return", () => {
  const first = newDryRunLines(undefined, ["a", "b"]);
  assert.deepEqual(first.fresh, ["a", "b"]);
  const second = newDryRunLines(first.state, ["a", "b", "c"]);
  assert.deepEqual(second.fresh, ["c"]);
  const third = newDryRunLines(second.state, ["c"]);
  assert.deepEqual(third.fresh, []);
  const fourth = newDryRunLines(third.state, ["a", "c"]);
  assert.deepEqual(fourth.fresh, ["a"]);
});

// ── Orchestration: lock, skips, failures ────────────────────────────────────────

function fakeStore(options: { lockHeld?: boolean; lastSuccess?: Record<string, Date> } = {}) {
  const calls = { acquired: 0, released: 0, skips: 0, started: [] as string[], finished: [] as Array<[string, boolean]>, skippedFinish: [] as string[] };
  const store: JobStore = {
    async acquireLock() {
      if (options.lockHeld) return null;
      calls.acquired++;
      return { release: async () => void calls.released++ };
    },
    async load(name) {
      const lastSuccessAt = options.lastSuccess?.[name] ?? null;
      return lastSuccessAt ? { lastSuccessAt, state: {} } : null;
    },
    async markStarted(name) {
      calls.started.push(name);
    },
    async markFinished(name, outcome) {
      calls.finished.push([name, outcome.ok]);
      if (outcome.skipped) calls.skippedFinish.push(name);
    },
    async recordSkip() {
      return ++calls.skips;
    },
  };
  return { store, calls };
}

const step = (name: string, everyMs: number, ran: string[], fail = false): JobStep => ({
  name,
  everyMs,
  async run() {
    ran.push(name);
    if (fail) throw new Error(`${name} exploded`);
    return { summary: "done" };
  },
});

test("a run that finds the advisory lock held logs a clear skip, counts it, and runs nothing", async () => {
  const { store, calls } = fakeStore({ lockHeld: true });
  const ran: string[] = [];
  const logs: string[] = [];
  const report = await runScheduledJobs({ steps: [step("a", 0, ran)], store, log: (l) => logs.push(l) });
  const again = await runScheduledJobs({ steps: [step("a", 0, ran)], store, log: (l) => logs.push(l) });

  assert.equal(report.skipped, true);
  assert.equal(report.exitCode, 0);
  assert.equal(again.skippedTotal, 2);
  assert.deepEqual(ran, []);
  assert.equal(calls.skips, 2);
  assert.match(logs[0], /SKIPPED: another run holds the advisory lock/);
  assert.ok(logs[0].includes(LOCK_NAME));
  assert.match(logs[1], /skipped runs so far: 2/);
});

test("a failing step does not stop the others, fails the run, and still releases the lock", async () => {
  const { store, calls } = fakeStore();
  const ran: string[] = [];
  const errors: string[] = [];
  const report = await runScheduledJobs({
    steps: [step("a", 0, ran, true), step("b", 0, ran)],
    store,
    log: () => {},
    logError: (l) => errors.push(l),
  });

  assert.deepEqual(ran, ["a", "b"]);
  assert.equal(report.exitCode, 1);
  assert.deepEqual(report.outcomes.map((o) => o.status), ["failed", "ok"]);
  assert.deepEqual(calls.finished, [["a", false], ["b", true]]);
  assert.equal(calls.released, 1);
  assert.match(errors[0], /a FAILED: a exploded/);
});

test("steps that are not yet due are skipped without being marked started", async () => {
  const now = new Date("2026-10-06T12:00:00Z");
  const { store, calls } = fakeStore({ lastSuccess: { slow: new Date(now.getTime() - 60_000) } });
  const ran: string[] = [];
  const report = await runScheduledJobs({
    steps: [step("fast", 0, ran), step("slow", 6 * 3_600_000, ran)],
    store,
    now: () => now,
    log: () => {},
  });
  assert.deepEqual(ran, ["fast"]);
  assert.deepEqual(calls.started, ["fast"]);
  assert.deepEqual(report.outcomes.map((o) => o.status), ["ok", "not_due"]);
  assert.equal(report.exitCode, 0);
});

// ── The configured steps ────────────────────────────────────────────────────────

function fakeJobs(calls: { expiry?: any; handoffMode?: string }): ScheduledJobRunners {
  return {
    runReturnRecovery: async () => ({ checked: 0, completed: 0, pending: 0 }),
    runOverdueReminders: async () => ({ remindersCreated: 0 }),
    runEarningsRelease: async () => ({ found: 0, released: 0 }),
    runDepositPaymentReminders: async () => 0,
    runDepositOpenNotifications: async () => 0,
    runClaimResponseReminders: async () => 0,
    runExtensionExpiry: async () => ({ declined: 0 }),
    runReturnPinRelease: async () => ({ checked: 0, released: 0, skipped: 0, failed: 0 }),
    runHandoffSweep: async (mode: "dry-run" | "live", log: (l: string) => void) => {
      calls.handoffMode = mode;
      log("[handoff-deadlines] DRY-RUN would change request 7 (BORROW, \"Tent\") deposit_timeout");
      return { depositExpiredCount: 0, dryRun: mode === "dry-run", candidates: [{}] } as any;
    },
    runExpirySweep: async (options: any) => {
      calls.expiry = options;
      return {
        expiredCount: 0,
        remindedCount: 2,
        failedCount: 0,
        dryRun: true,
        candidates: [
          { requestId: 9, action: "expire" as const, itemName: "Tent", cutoff: new Date("2026-10-05T00:00:00Z") },
          { requestId: 10, action: "remind" as const, itemName: "Lamp", cutoff: new Date("2026-10-07T00:00:00Z") },
        ],
      };
    },
  };
}

test("by default the expiry and handoff sweeps are dry runs and every expiry reminder is off", async () => {
  const calls: { expiry?: any; handoffMode?: string } = {};
  const steps = buildSteps(fakeJobs(calls), {} as NodeJS.ProcessEnv, async () => 0);
  assert.deepEqual(steps.map((s) => s.name), [
    "return-recovery",
    "request-expiry",
    "handoff-deadlines",
    "earnings-release",
    "return-pin-release",
    "deposit-payment-reminders",
    "deposit-open-notifications",
    "claim-response-reminders",
    "extension-expiry",
    "overdue-reminders",
    "rate-limit-cleanup",
  ]);

  const logs: string[] = [];
  const { store } = fakeStore();
  await runScheduledJobs({ steps, store, log: (l) => logs.push(l) });

  assert.equal(calls.handoffMode, "dry-run");
  assert.equal(calls.expiry.expireDryRun, true);
  assert.equal(calls.expiry.reminders, false);
  assert.equal(calls.expiry.maxCutoffAgeMs, EXPIRY_SWEEP_MAX_CUTOFF_AGE_MS);
  assert.ok(logs.some((l) => l.includes("DRY-RUN would expire request 9")));
  assert.ok(!logs.some((l) => l.includes("request 10")), "reminder candidates are not reported as expiries");
  assert.ok(logs.some((l) => l.includes("[scheduled-jobs] request-expiry: mode=dry-run reminders=off")));
});

test("switches take effect from the environment", async () => {
  const calls: { expiry?: any; handoffMode?: string } = {};
  const env = {
    SCHEDULED_JOBS_EXPIRY_MODE: "live",
    SCHEDULED_JOBS_EXPIRY_REMINDERS: "on",
    SCHEDULED_JOBS_HANDOFF_MODE: "off",
  } as NodeJS.ProcessEnv;
  const steps = buildSteps(fakeJobs(calls), env, async () => 0);
  assert.ok(!steps.some((s) => s.name === "handoff-deadlines"));
  const { store } = fakeStore();
  await runScheduledJobs({ steps, store, log: () => {} });
  assert.equal(calls.expiry.expireDryRun, false);
  assert.equal(calls.expiry.reminders, true, "reminders come back on with SCHEDULED_JOBS_EXPIRY_REMINDERS=on");
});

// ── jobs:run is a report by default ─────────────────────────────────────────────

test("no flag is the deployed run; --dry-run and --live are explicit; conflicts and typos fail closed", () => {
  assert.equal(parseInvocation([]), "deployed");
  assert.equal(parseInvocation(["--dry-run"]), "dry-run");
  assert.equal(parseInvocation(["--live"]), "live");
  assert.throws(() => parseInvocation(["--dry-run", "--live"]), /cannot be combined/);
  assert.throws(() => parseInvocation(["--dryrun"]), /Unknown option/);
  // `pnpm jobs:run --live` appends --live after the script's own --dry-run: that must refuse, not go live.
  assert.throws(() => parseInvocation(["--dry-run", "--live"]));
});

test("the live warning names the database host and every live step, never credentials", () => {
  const env = {
    JOBS_DATABASE_URL: "postgres://app_user:hunter2@prod-db.example.com:5432/shareswap",
    SCHEDULED_JOBS_EXPIRY_MODE: "live",
  } as NodeJS.ProcessEnv;
  const warning = liveWarning(env);
  assert.match(warning, /LIVE RUN/);
  assert.match(warning, /database host: prod-db\.example\.com/);
  assert.match(warning, /return-recovery:\s+LIVE/);
  assert.match(warning, /overdue-reminders: LIVE/);
  assert.match(warning, /request-expiry:\s+LIVE; reminders off/, "reminders are off unless switched on");
  assert.match(liveWarning({ ...env, SCHEDULED_JOBS_EXPIRY_REMINDERS: "on" } as NodeJS.ProcessEnv), /request-expiry:\s+LIVE; reminders ON/);
  assert.match(warning, /Ctrl\+C/);
  assert.ok(!/hunter2|app_user/.test(warning), "no credentials in the warning");
  assert.equal(databaseHost({ JOBS_DATABASE_URL: "not a url" } as NodeJS.ProcessEnv), "(unparseable JOBS_DATABASE_URL)");
});

test("the jobs database must be on exactly the host named, and no refusal shows the connection string", () => {
  const url = "postgresql://app_user:hunter2@ep-holy-bonus-1.eu.neon.tech/neondb?sslmode=require";
  const resolve = (JOBS_DATABASE_URL: string | undefined, JOBS_DATABASE_HOST: string | undefined) =>
    resolveJobsDatabase({ JOBS_DATABASE_URL, JOBS_DATABASE_HOST, DATABASE_URL: url } as NodeJS.ProcessEnv);
  for (const host of ["ep-holy-bonus-1.eu.neon.tech", "  EP-Holy-Bonus-1.eu.neon.tech "]) {
    assert.deepEqual(resolve(url, host), { ok: true, url, host: "ep-holy-bonus-1.eu.neon.tech", name: "neondb" });
  }
  const refused: [string | undefined, string | undefined, RegExp][] = [
    [undefined, "ep-holy-bonus-1.eu.neon.tech", /JOBS_DATABASE_URL is not set/],
    [url, undefined, /JOBS_DATABASE_HOST is not set/],
    [url, "helium", /wrong database: .*ep-holy-bonus-1\.eu\.neon\.tech.*helium/],
    // Close is not enough: a shortened name and the pooled address are different hosts.
    [url, "ep-holy-bonus-1", /wrong database/],
    [url, "ep-holy-bonus-1-pooler.eu.neon.tech", /wrong database/],
    // A whole connection string pasted into the host setting is not echoed.
    [url, url, /host name alone/],
    [`psql '${url}'`, "ep-holy-bonus-1.eu.neon.tech", /not a connection string/],
    ["https://app_user:hunter2@ep-holy-bonus-1.eu.neon.tech/neondb", "ep-holy-bonus-1.eu.neon.tech", /must start with postgresql/],
    // The driver would go to the host= option instead of the one in the address.
    [`${url}&host=elsewhere.example.com`, "ep-holy-bonus-1.eu.neon.tech", /host= or hostaddr=/],
    ["postgresql://app_user:hunter2@ep-holy-bonus-1.eu.neon.tech", "ep-holy-bonus-1.eu.neon.tech", /database name/],
  ];
  for (const [address, host, reason] of refused) {
    const result = resolve(address, host);
    assert.ok(!result.ok, `${address} ${host}`);
    assert.match(result.problem, reason);
    assert.doesNotMatch(result.problem, /hunter2|app_user/);
  }
});

test("a dry run needs only the database and cannot reach any live runner", async () => {
  assert.deepEqual(findMissingSecrets({ JOBS_DATABASE_URL: "x", JOBS_DATABASE_HOST: "h" } as NodeJS.ProcessEnv, { reportOnly: true }), []);
  assert.deepEqual(findMissingSecrets({ DATABASE_URL: "x" } as NodeJS.ProcessEnv, { reportOnly: true }), ["JOBS_DATABASE_URL", "JOBS_DATABASE_HOST"]);

  const touched: string[] = [];
  const jobs: ScheduledJobRunners = {
    runReturnRecovery: async () => (touched.push("recovery"), { checked: 0, completed: 0, pending: 0 }),
    runOverdueReminders: async () => (touched.push("overdue"), { remindersCreated: 0 }),
    runEarningsRelease: async () => (touched.push("earnings"), { found: 0, released: 0 }),
    runDepositPaymentReminders: async () => (touched.push("deposit-payment"), 0),
    runDepositOpenNotifications: async () => (touched.push("deposit-open"), 0),
    runClaimResponseReminders: async () => (touched.push("claim-response"), 0),
    runExtensionExpiry: async () => (touched.push("extension-expiry"), { declined: 0 }),
      runReturnPinRelease: async () => (touched.push("return-pin-release"), { checked: 0, released: 0, skipped: 0, failed: 0 }),
    runHandoffSweep: async (mode) => {
      touched.push(`handoff:${mode}`);
      return { depositExpiredCount: 0, dryRun: true, candidates: [] } as any;
    },
    runExpirySweep: async (options) => {
      touched.push(`expiry:${JSON.stringify({ dryRun: options.dryRun, expireDryRun: options.expireDryRun, reminders: options.reminders })}`);
      return { expiredCount: 0, remindedCount: 0, failedCount: 0, dryRun: true, candidates: [] };
    },
  };
  // Even with everything switched live in the environment, a dry run ignores it.
  const env = { SCHEDULED_JOBS_EXPIRY_MODE: "live", SCHEDULED_JOBS_HANDOFF_MODE: "live" } as NodeJS.ProcessEnv;
  let cleanups = 0;
  const steps = buildSteps(jobs, env, async () => (cleanups++, 0), { reportOnly: true });
  assert.deepEqual(steps.map((s) => s.name), ["request-expiry", "handoff-deadlines"]);

  const report = await runScheduledJobs({ steps, store: createMemoryJobStore(), log: () => {} });
  assert.equal(report.exitCode, 0);
  assert.deepEqual(touched, ['expiry:{"dryRun":true}', "handoff:dry-run"]);
  assert.equal(cleanups, 0);
});

// ── The "request-expiry" kill switch (job_switches) ─────────────────────────────

const switchDecision = (mode: "live" | "dry-run" | "off"): SwitchDecision => ({ ok: true, mode, maxCutoffAgeMs: null, source: "table" });

async function runWithSwitch(env: Record<string, string>, resolve: (envMode: string) => Promise<SwitchDecision>) {
  const calls: { expiry?: any; handoffMode?: string } = {};
  const steps = buildSteps(fakeJobs(calls), env as NodeJS.ProcessEnv, async () => 0, {
    resolveSwitch: (name, envMode) => (name === "request-expiry" ? (resolve as any)(envMode) : Promise.resolve({ ok: true, mode: envMode, maxCutoffAgeMs: null, source: "env" })),
  });
  const logs: string[] = [];
  const { store, calls: storeCalls } = fakeStore();
  await runScheduledJobs({ steps, store, log: (l) => logs.push(l) });
  return { calls, logs, storeCalls };
}

test("a switch row overrides the environment, both ways", async () => {
  const off = await runWithSwitch({ SCHEDULED_JOBS_EXPIRY_MODE: "live" }, async () => switchDecision("off"));
  assert.equal(off.calls.expiry, undefined, "row off beats env live: the sweep never ran");

  const live = await runWithSwitch({ SCHEDULED_JOBS_EXPIRY_MODE: "off" }, async () => switchDecision("live"));
  assert.equal(live.calls.expiry.expireDryRun, false);

  const dry = await runWithSwitch({ SCHEDULED_JOBS_EXPIRY_MODE: "live" }, async () => switchDecision("dry-run"));
  assert.equal(dry.calls.expiry.expireDryRun, true);
});

test("the switch resolver is handed the environment mode, so no row falls back to it", async () => {
  const seen: string[] = [];
  await runWithSwitch({ SCHEDULED_JOBS_EXPIRY_MODE: "live" }, async (envMode) => {
    seen.push(envMode);
    return { ok: true, mode: envMode as any, maxCutoffAgeMs: null, source: "env" };
  });
  assert.deepEqual(seen, ["live"]);
});

test("a failed read of job_switches skips the expiry step and never enables anything", async () => {
  for (const mode of ["live", "dry-run", "off"]) {
    const result = await runWithSwitch({ SCHEDULED_JOBS_EXPIRY_MODE: mode }, async () => ({
      ok: false,
      error: 'relation "job_switches" does not exist',
    }));
    assert.equal(result.calls.expiry, undefined, `env ${mode}: no expiry sweep, so no expiry and no reminder`);
    assert.ok(result.logs.some((l) => /SKIPPED: could not read the job switch/.test(l)));
    // The other steps are not held up by it.
    assert.ok(result.storeCalls.started.includes("overdue-reminders"));
    assert.equal(result.calls.handoffMode, "dry-run");
  }
});

test("without a switch resolver the environment alone decides, as before", async () => {
  const steps = buildSteps(fakeJobs({}), { SCHEDULED_JOBS_EXPIRY_MODE: "off" } as NodeJS.ProcessEnv, async () => 0);
  assert.ok(!steps.some((s) => s.name === "request-expiry"));
});

test("report-only runs never read the switch", async () => {
  let reads = 0;
  const steps = buildSteps(fakeJobs({}), {} as NodeJS.ProcessEnv, async () => 0, {
    reportOnly: true,
    resolveSwitch: async () => (reads++, switchDecision("live")),
  });
  await runScheduledJobs({ steps, store: createMemoryJobStore(), log: () => {} });
  assert.equal(reads, 0);
});

// ── Every step honours its own switch row, under the plain job name ─────────────

const ALL_STEPS = ["return-recovery", "request-expiry", "handoff-deadlines", "earnings-release", "return-pin-release", "deposit-payment-reminders", "deposit-open-notifications", "claim-response-reminders", "extension-expiry", "overdue-reminders", "rate-limit-cleanup"];

function countingJobs() {
  const ran: string[] = [];
  const jobs = fakeJobs({});
  const wrapped: ScheduledJobRunners = {
    runReturnRecovery: async () => (ran.push("return-recovery"), { checked: 0, completed: 0, pending: 0 }),
    runOverdueReminders: async () => (ran.push("overdue-reminders"), { remindersCreated: 0 }),
    runEarningsRelease: async () => (ran.push("earnings-release"), { found: 0, released: 0 }),
    runDepositPaymentReminders: async () => (ran.push("deposit-payment-reminders"), 0),
    runDepositOpenNotifications: async () => (ran.push("deposit-open-notifications"), 0),
    runClaimResponseReminders: async () => (ran.push("claim-response-reminders"), 0),
    runExtensionExpiry: async () => (ran.push("extension-expiry"), { declined: 0 }),
      runReturnPinRelease: async () => (ran.push("return-pin-release"), { checked: 0, released: 0, skipped: 0, failed: 0 }),
    runHandoffSweep: async (mode, log) => (ran.push(`handoff-deadlines:${mode}`), jobs.runHandoffSweep(mode, log)),
    runExpirySweep: async (o) => (ran.push(`request-expiry:${o.expireDryRun ? "dry-run" : "live"}`), jobs.runExpirySweep(o)),
  };
  return { wrapped, ran };
}

async function runAll(resolve: (name: string, envMode: string) => Promise<SwitchDecision>) {
  const { wrapped, ran } = countingJobs();
  let cleanups = 0;
  // Asking for account deletion changes nothing: the script has no such step.
  const steps = buildSteps(wrapped, { ACCOUNT_DELETION_FINALIZE_MODE: "live" } as NodeJS.ProcessEnv, async () => (cleanups++, 0), { resolveSwitch: resolve as any });
  assert.deepEqual(steps.map((s) => s.name), ALL_STEPS, "with a resolver every step is listed");
  const logs: string[] = [];
  const { store, calls } = fakeStore();
  const report = await runScheduledJobs({ steps, store, log: (l) => logs.push(l), logError: (l) => logs.push(l) });
  return { ran, cleanups, logs, calls, report };
}

test("a disabled job's work is not called, for each of the eleven steps", async () => {
  for (const off of ALL_STEPS) {
    const asked: string[] = [];
    const result = await runAll(async (name, envMode) => {
      asked.push(name);
      return name === off ? switchDecision("off") : { ok: true, mode: envMode as any, maxCutoffAgeMs: null, source: "env" };
    });
    assert.deepEqual(asked.sort(), [...ALL_STEPS].sort(), "each step reads its own row, by plain name");
    const stepRan = (n: string) => result.ran.some((r) => r.startsWith(n)) || (n === "rate-limit-cleanup" && result.cleanups > 0);
    assert.equal(stepRan(off), false, `${off} is off: its work was not called`);
    for (const other of ALL_STEPS.filter((n) => n !== off)) assert.equal(stepRan(other), true, `${other} still ran`);
    assert.ok(result.calls.skippedFinish.includes(off));
  }
});

test("a failed switch read skips every step and enables nothing", async () => {
  const result = await runAll(async () => ({ ok: false, error: "connection refused" }));
  assert.deepEqual(result.ran, []);
  assert.equal(result.cleanups, 0);
  assert.equal(result.report.exitCode, 0);
  assert.equal(result.logs.filter((l) => /SKIPPED: could not read the job switch/.test(l)).length, 11);
  assert.deepEqual(result.report.outcomes.map((o) => o.status), Array(11).fill("skipped"));
});

test("a dry-run switch skips the jobs that have no dry-run, and dry-runs the sweeps", async () => {
  const result = await runAll(async () => switchDecision("dry-run"));
  assert.deepEqual(result.ran.sort(), ["handoff-deadlines:dry-run", "request-expiry:dry-run"]);
  assert.equal(result.cleanups, 0);
  assert.deepEqual(
    result.calls.skippedFinish.sort(),
    ["claim-response-reminders", "deposit-open-notifications", "deposit-payment-reminders", "earnings-release", "extension-expiry", "overdue-reminders", "rate-limit-cleanup", "return-pin-release", "return-recovery"],
  );
});

test("a row turns a step on that the environment turned off, and each row beats the environment both ways", async () => {
  const { wrapped, ran } = countingJobs();
  const env = { SCHEDULED_JOBS_HANDOFF_MODE: "off", SCHEDULED_JOBS_EXPIRY_MODE: "live" } as NodeJS.ProcessEnv;
  const steps = buildSteps(wrapped, env, async () => 0, {
    resolveSwitch: async (name, envMode) =>
      name === "handoff-deadlines" ? switchDecision("live") : name === "request-expiry" ? switchDecision("off") : { ok: true, mode: envMode, maxCutoffAgeMs: null, source: "env" },
  });
  await runScheduledJobs({ steps, store: fakeStore().store, log: () => {} });
  assert.ok(ran.includes("handoff-deadlines:live"), "row live beats env off");
  assert.ok(!ran.some((r) => r.startsWith("request-expiry")), "row off beats env live");
});

test("a skipped step leaves last_success_at alone, so it is not held back after the switch comes on", async () => {
  const steps = buildSteps(countingJobs().wrapped, {} as NodeJS.ProcessEnv, async () => 0, {
    resolveSwitch: async (name, envMode) => (name === "overdue-reminders" ? switchDecision("off") : { ok: true, mode: envMode, maxCutoffAgeMs: null, source: "env" }),
  });
  const { store, calls } = fakeStore();
  await runScheduledJobs({ steps, store, log: () => {} });
  assert.deepEqual(calls.skippedFinish.sort(), ["overdue-reminders"]);
});

test("account deletion is never a step of this script, whatever the environment and the switches say", async () => {
  for (const mode of ["live", "dry-run"] as const) {
    const { wrapped } = countingJobs();
    const asked: string[] = [];
    const env = { ACCOUNT_DELETION_FINALIZE_MODE: mode } as NodeJS.ProcessEnv;
    const steps = buildSteps(wrapped, env, async () => 0, {
      resolveSwitch: async (name) => (asked.push(name), switchDecision(mode)),
    });
    await runScheduledJobs({ steps, store: fakeStore().store, log: () => {} });
    assert.ok(!steps.some((s) => s.name.includes("deletion")), mode);
    assert.ok(!asked.some((name) => name.includes("deletion")), "its switch is not even read");
    assert.ok(!buildSteps(wrapped, env, async () => 0).some((s) => s.name.includes("deletion")));
  }
});

test("the job alert monitor is the last step, runs live by default, and is dry-run on a dry-run switch", async () => {
  const emptyChecks = { returns: async () => [], deletions: async () => [], earnings: async () => [], handoffs: async () => [], expiries: async () => [], pinRefunds: async () => [] };
  const jobAlerts = { query: async () => ({ rows: [] }), checks: emptyChecks, send: async () => true };
  const build = (row?: "dry-run" | "off") =>
    buildSteps(countingJobs().wrapped, {} as NodeJS.ProcessEnv, async () => 0, {
      jobAlerts,
      resolveSwitch: async (name, envMode) => (name === "job-alerts" && row ? switchDecision(row) : { ok: true, mode: envMode, maxCutoffAgeMs: null, source: "env" }),
    });
  const steps = build();
  assert.equal(steps[steps.length - 1].name, "job-alerts");
  assert.ok(!buildSteps(countingJobs().wrapped, {} as NodeJS.ProcessEnv, async () => 0).some((s) => s.name === "job-alerts"), "no lookups given: not a step");

  const live = await runScheduledJobs({ steps, store: fakeStore().store, log: () => {} });
  assert.match(live.outcomes.find((o) => o.name === "job-alerts")!.summary!, /mode=live/);
  const dry = await runScheduledJobs({ steps: build("dry-run"), store: fakeStore().store, log: () => {} });
  assert.match(dry.outcomes.find((o) => o.name === "job-alerts")!.summary!, /mode=dry-run/);
  const off = await runScheduledJobs({ steps: build("off"), store: fakeStore().store, log: () => {} });
  assert.equal(off.outcomes.find((o) => o.name === "job-alerts")!.status, "skipped");
});
