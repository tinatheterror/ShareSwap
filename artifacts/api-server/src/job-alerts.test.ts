import assert from "node:assert/strict";
import { test } from "node:test";
import {
  FAILING_AFTER_RUNS, RECORD_CHECK_EVERY_MS, STUCK_AFTER_MS, emptyState, runJobAlertMonitor, watchedJobs,
  type MonitorResult, type RecordChecks, type StuckRecord,
} from "./job-alerts";
import type { JobMode } from "./scheduled-job-options";

// The job alert monitor against an in-memory scheduled_job_runs / job_switches: no database, no email provider.

const T0 = new Date("2026-12-30T12:00:00.000Z");
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
const hours = (h: number) => h * 3_600_000;

type RunRow = { status: string; startedAt: Date; successAt: Date | null; runs: number };

function world() {
  const runs = new Map<string, RunRow>();
  const modes = new Map<string, JobMode>();
  const switchedAt = new Map<string, Date>();
  const checkResults: Record<keyof RecordChecks, StuckRecord[] | Error> = { returns: [], deletions: [], earnings: [], handoffs: [], expiries: [], pinRefunds: [] };
  const sent: { subject: string; heading: string; lines: string[]; footer: string[] }[] = [];
  const logs: string[] = [];
  const control = { sendFails: 0, dryRun: false };
  let state: Record<string, unknown> | undefined;

  const check = (kind: keyof RecordChecks) => async () => {
    const r = checkResults[kind];
    if (r instanceof Error) throw r;
    return r;
  };
  const checks: RecordChecks = { returns: check("returns"), deletions: check("deletions"), earnings: check("earnings"), handoffs: check("handoffs"), expiries: check("expiries"), pinRefunds: check("pinRefunds") };

  const query = async (text: string, params: unknown[]) => {
    if (text.includes("FROM scheduled_job_runs")) {
      const names = params[0] as string[];
      return {
        rows: names.filter((n) => runs.has(n)).map((n) => {
          const r = runs.get(n)!;
          return { job_name: n, last_status: r.status, last_started_at: r.startedAt, last_success_at: r.successAt, run_count: r.runs };
        }),
      };
    }
    if (text.includes("FROM job_switches")) {
      const when = switchedAt.get(params[0] as string);
      return { rows: when ? [{ updated_at: when }] : [] };
    }
    throw new Error(`unexpected query: ${text}`);
  };

  const pass = async (now: Date): Promise<MonitorResult> => {
    const result = await runJobAlertMonitor({
      now,
      env: {} as NodeJS.ProcessEnv,
      state,
      query,
      checks,
      dryRun: control.dryRun,
      log: (l) => logs.push(l),
      resolveSwitch: async (job, envMode) => ({ ok: true, mode: modes.get(job) ?? "off", maxCutoffAgeMs: null, source: switchedAt.has(job) ? "table" : "env" }) as any,
      send: async (email) => {
        if (control.sendFails > 0) {
          control.sendFails--;
          return false;
        }
        sent.push(email);
        return true;
      },
    });
    // The runner saves the state only when the step returns one: a dry run returns the same state it was given.
    state = result.state as unknown as Record<string, unknown>;
    return result;
  };

  return { runs, modes, switchedAt, checkResults, sent, logs, control, pass, getState: () => state };
}

const fail = (w: ReturnType<typeof world>, job: string, minute: number, runs: number, successAt: Date | null = at(0)) =>
  w.runs.set(job, { status: "failed", startedAt: at(minute), successAt, runs });
const ok = (w: ReturnType<typeof world>, job: string, minute: number, runs: number) =>
  w.runs.set(job, { status: "ok", startedAt: at(minute), successAt: at(minute), runs });

test("a job that keeps failing sends exactly one email, and one more when it is fixed", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  ok(w, "return-recovery", 0, 1);
  await w.pass(at(0));

  // The job fails every minute for ten minutes; the monitor looks every minute.
  for (let m = 1; m <= 10; m++) {
    fail(w, "return-recovery", m, 1 + m);
    await w.pass(at(m));
  }
  assert.equal(w.sent.length, 1, "ten failed runs, one email");
  assert.equal(w.sent[0].subject, "ShareSwap alert: Return recovery is failing");
  assert.match(w.sent[0].lines.join("\n"), /failed its last 3 runs in a row/, "it says what failed");
  assert.match(w.sent[0].lines.join("\n"), /Since: 2026-12-30 12:01 UTC/, "and since when");
  assert.match(w.sent[0].lines.join("\n"), /What to do:.*scheduled_job_runs/, "and what to do");

  // Still failing an hour later: still just that one email.
  fail(w, "return-recovery", 70, 71);
  await w.pass(at(70));
  assert.equal(w.sent.length, 1);

  // Fixed.
  ok(w, "return-recovery", 71, 72);
  await w.pass(at(71));
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[1].subject, "ShareSwap fixed: Return recovery is failing");
  for (let m = 72; m < 80; m++) {
    ok(w, "return-recovery", m, 1 + m);
    await w.pass(at(m));
  }
  assert.equal(w.sent.length, 2, "nothing more once it stays fixed");
});

test("two failures are not enough, three are, and one good run starts the count again", async () => {
  const w = world();
  w.modes.set("earnings-release", "live");
  ok(w, "earnings-release", 0, 1);
  await w.pass(at(0));
  fail(w, "earnings-release", 1, 2);
  await w.pass(at(1));
  fail(w, "earnings-release", 2, 3);
  await w.pass(at(2));
  assert.equal(w.sent.length, 0, `${FAILING_AFTER_RUNS - 1} failures: nothing yet`);
  ok(w, "earnings-release", 3, 4);
  await w.pass(at(3));
  fail(w, "earnings-release", 4, 5);
  await w.pass(at(4));
  fail(w, "earnings-release", 5, 6);
  await w.pass(at(5));
  assert.equal(w.sent.length, 0, "a success in between restarted the count");
  fail(w, "earnings-release", 6, 7);
  await w.pass(at(6));
  assert.equal(w.sent.length, 1);
});

test("a monitor that looks less often than the job runs still counts every failed run", async () => {
  const w = world();
  w.modes.set("handoff-deadlines", "live");
  ok(w, "handoff-deadlines", 0, 10);
  await w.pass(at(0));
  fail(w, "handoff-deadlines", 4, 12); // two failed runs since the last look (run_count 10 -> 12)
  await w.pass(at(5));
  assert.equal(w.sent.length, 0);
  fail(w, "handoff-deadlines", 9, 15); // three more
  await w.pass(at(10));
  assert.equal(w.sent.length, 1);
});

test("the API server's timer and the script both count for one job; the latest run decides", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  ok(w, "return-recovery", 0, 1);
  ok(w, "timer:return-recovery", 0, 1);
  await w.pass(at(0));
  for (let m = 1; m <= 3; m++) {
    fail(w, "timer:return-recovery", m, 1 + m);
    await w.pass(at(m));
  }
  assert.equal(w.sent.length, 1);
});

test("a job that is switched off or in dry-run is never watched", async () => {
  const w = world();
  w.modes.set("account-deletion-finalize", "off");
  w.modes.set("request-expiry", "dry-run");
  fail(w, "account-deletion-finalize", 1, 9, null);
  fail(w, "request-expiry", 1, 9, null);
  for (let m = 1; m <= 60; m += 5) await w.pass(at(m));
  assert.equal(w.sent.length, 0);
});

test("a live job that stops succeeding is reported once, after the time it is allowed, and again only when fixed", async () => {
  const w = world();
  w.modes.set("handoff-deadlines", "live");
  ok(w, "handoff-deadlines", 0, 1);
  const allowed = watchedJobs({} as NodeJS.ProcessEnv).find((j) => j.job === "handoff-deadlines")!.staleAfterMs;
  await w.pass(at(1));
  await w.pass(at(allowed / 60_000));
  assert.equal(w.sent.length, 0, "not yet");
  for (const m of [16, 17, 30, 120]) await w.pass(at(m));
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].subject, "ShareSwap alert: Handoff sweep has not run");
  ok(w, "handoff-deadlines", 121, 2);
  await w.pass(at(121));
  assert.equal(w.sent.length, 2);
  assert.match(w.sent[1].subject, /fixed/);
});

test("a job switched live a moment ago, or never run, gets the allowed time before it is reported", async () => {
  const w = world();
  w.modes.set("request-expiry", "live");
  w.switchedAt.set("request-expiry", at(100));
  ok(w, "request-expiry", 0, 1); // an old success from before the switch
  await w.pass(at(105));
  assert.equal(w.sent.length, 0, "switched live 5 minutes ago");
  await w.pass(at(130));
  assert.equal(w.sent.length, 1);
  assert.match(w.sent[0].lines.join("\n"), /Request expiry is switched on but has not succeeded/);

  const fresh = world();
  fresh.modes.set("account-deletion-finalize", "live");
  await fresh.pass(at(0));
  await fresh.pass(at(60));
  assert.equal(fresh.sent.length, 0, "never run, first seen an hour ago, allowed two");
  await fresh.pass(at(125));
  assert.equal(fresh.sent.length, 1);
  assert.match(fresh.sent[0].lines.join("\n"), /no successful run on record/);
});

test("one request that keeps failing is reported after 24 hours even though the job says ok", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  w.checkResults.returns = [{ id: 4521, since: new Date(T0.getTime() - hours(30)) }];
  const lines: string[] = [];
  for (let m = 0; m < 60; m++) {
    ok(w, "return-recovery", m, 1 + m); // the job itself reports ok every minute
    await w.pass(at(m));
  }
  assert.equal(w.sent.length, 1, "an hour of passes, one email");
  const text = w.sent[0].lines.join("\n");
  assert.match(text, /#4521/);
  assert.match(text, /pending since 2026-12-29 06:00 UTC/);
  assert.equal(w.sent[0].subject, "ShareSwap alert: Return release #4521 is stuck");
  lines.push(text);

  // It completes: the next check says so, and the fixed email follows once.
  w.checkResults.returns = [];
  for (let m = 60; m < 90; m++) {
    ok(w, "return-recovery", m, 1 + m);
    await w.pass(at(m));
  }
  assert.equal(w.sent.length, 2);
  assert.equal(w.sent[1].subject, "ShareSwap fixed: Return release #4521 is stuck");
});

test("a stuck record that cannot be dated waits 24 hours from when it was first seen, and a deletion past its date is reported by id", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  w.modes.set("account-deletion-finalize", "live");
  ok(w, "return-recovery", 0, 1);
  ok(w, "account-deletion-finalize", 0, 1);
  w.checkResults.earnings = [{ id: 31, since: null }];
  w.checkResults.deletions = [{ id: 905, since: new Date(T0.getTime() - hours(25)) }];

  await w.pass(at(0));
  assert.equal(w.sent.length, 1, "the deletion is already 25 hours late");
  assert.match(w.sent[0].lines.join("\n"), /Account #905 passed its 14-day deletion date/);
  assert.ok(!w.sent[0].lines.join("\n").includes("#31"), "the earnings are only just noticed");

  // Keep both jobs healthy while time passes.
  for (const m of [60, 600, 1380]) {
    ok(w, "return-recovery", m, m);
    ok(w, "account-deletion-finalize", m, m);
    await w.pass(at(m));
  }
  assert.equal(w.sent.length, 1, "23 hours after first seen");
  ok(w, "return-recovery", 1450, 1450);
  ok(w, "account-deletion-finalize", 1450, 1450);
  await w.pass(at(1450));
  assert.equal(w.sent.length, 2);
  assert.match(w.sent[1].lines.join("\n"), /Held rental earnings on request #31/);
});

test("the record checks run every few minutes, not every pass", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  let calls = 0;
  const original = w.checkResults;
  Object.defineProperty(w.checkResults, "returns", { get: () => { calls++; return []; }, configurable: true });
  ok(w, "return-recovery", 0, 1);
  for (let m = 0; m < 25; m++) await w.pass(at(m));
  assert.equal(calls, Math.ceil(25 / (RECORD_CHECK_EVERY_MS / 60_000)));
  void original;
});

test("a check that fails says nothing: it neither raises a problem nor clears one", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  w.checkResults.returns = [{ id: 7, since: new Date(T0.getTime() - STUCK_AFTER_MS - 1000) }];
  ok(w, "return-recovery", 0, 1);
  await w.pass(at(0));
  assert.equal(w.sent.length, 1);

  w.checkResults.returns = new Error("connection refused");
  for (let m = 10; m < 60; m += 10) {
    ok(w, "return-recovery", m, 1 + m);
    await w.pass(at(m));
  }
  assert.equal(w.sent.length, 1, "no 'fixed' email just because the check could not run");
  assert.ok(w.logs.some((l) => /could not check stuck returns/.test(l)));
});

test("an email that cannot be sent is tried again next run, and still only one arrives", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  w.checkResults.returns = [{ id: 12, since: new Date(T0.getTime() - hours(40)) }];
  ok(w, "return-recovery", 0, 1);
  w.control.sendFails = 2;
  const first = await w.pass(at(0));
  assert.equal(first.emailsFailed, 1);
  assert.equal(Object.keys((w.getState() as any).open).length, 0, "not marked as reported");
  await w.pass(at(1));
  assert.equal(w.sent.length, 0);
  const third = await w.pass(at(2));
  assert.equal(third.emailsSent, 1);
  for (let m = 3; m < 20; m++) {
    ok(w, "return-recovery", m, 1 + m); // the job itself stays healthy
    await w.pass(at(m));
  }
  assert.equal(w.sent.length, 1);
});

test("a dry run reports nothing by email and remembers nothing as reported", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  w.checkResults.returns = [{ id: 12, since: new Date(T0.getTime() - hours(40)) }];
  ok(w, "return-recovery", 0, 1);
  w.control.dryRun = true;
  const r = await w.pass(at(0));
  assert.equal(w.sent.length, 0);
  assert.equal(r.opened.length, 1, "it saw the problem");
  assert.ok(w.logs.some((l) => /DRY-RUN would email: Return release #12 is stuck/.test(l)));
  assert.deepEqual((w.getState() as any).open, {});
  w.control.dryRun = false;
  await w.pass(at(1));
  assert.equal(w.sent.length, 1, "live afterwards, it is reported");
});

test("emails carry record numbers and job names only: no error text, names or addresses", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  w.runs.set("return-recovery", { status: "failed", startedAt: at(1), successAt: at(0), runs: 2 });
  w.checkResults.returns = [{ id: 99, since: new Date(T0.getTime() - hours(30)) }];
  await w.pass(at(0));
  for (let m = 1; m <= 3; m++) {
    fail(w, "return-recovery", m, 1 + m);
    await w.pass(at(m));
  }
  const text = w.sent.flatMap((e) => [e.subject, e.heading, ...e.lines, ...e.footer]).join("\n");
  assert.ok(!/@/.test(text), "no email address");
  assert.match(text, /#99/);
  assert.match(text, /scheduled_job_runs/, "it tells the owner where the error text is");
});

test("many stuck records go out as one email with a count, not one email each", async () => {
  const w = world();
  w.modes.set("return-recovery", "live");
  ok(w, "return-recovery", 0, 1);
  w.checkResults.returns = Array.from({ length: 45 }, (_, i) => ({ id: 1000 + i, since: new Date(T0.getTime() - hours(30)) }));
  await w.pass(at(0));
  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0].lines.length, 31);
  assert.match(w.sent[0].lines[30], /and 15 more/);
  await w.pass(at(11));
  assert.equal(w.sent.length, 1);
});
