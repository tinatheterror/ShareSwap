// The jobs project's lock (lib/db/src/jobs-only.ts): each way of reaching the database is tried on its own, with a pretend database that
// only counts who connects, so "refused" means nothing ever got as far as the database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { jobsOnlyMode } from "@workspace/db/jobs-only";
import { pool } from "@workspace/db";
import { applyStartupMigrations, createTableIfMissing, ensureCancellationRecord, ensureJobSwitchesTable, ensureScheduledJobRunsTable, RATE_LIMIT_STORE_SQL } from "./startup-migrations";

const apiDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.join(apiDir, "..", "..");
const dbDir = path.join(root, "lib", "db");

let connections = 0;
const fakeDatabase = net.createServer((socket) => { connections += 1; socket.destroy(); });
let fakeUrl = "";

before(async () => {
  await new Promise<void>((resolve) => fakeDatabase.listen(0, "127.0.0.1", resolve));
  fakeUrl = `postgresql://nobody@127.0.0.1:${(fakeDatabase.address() as net.AddressInfo).port}/shareswap_test`;
});
after(async () => {
  fakeDatabase.close();
  await pool.end();
});

/** A clean environment: nothing of this test process leaks into the child. */
function run(command: string, args: string[], env: Record<string, string | undefined>, cwd = apiDir) {
  connections = 0;
  const childEnv = Object.fromEntries(Object.entries({ PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: fakeUrl, ...env }).filter(([, v]) => v !== undefined)) as NodeJS.ProcessEnv;
  return new Promise<{ status: number | null; output: string }>((resolve) => {
    const child = spawn(command, args, { cwd, env: childEnv, timeout: 90_000 });
    let output = "";
    child.stdout.on("data", (d) => (output += d));
    child.stderr.on("data", (d) => (output += d));
    child.on("close", (status) => resolve({ status, output }));
  });
}
const tsx = (file: string, env: Record<string, string | undefined>, args: string[] = []) => run(process.execPath, ["--import", "tsx", file, ...args], env);

/** The two settings the script connects with. DATABASE_URL stays the counting pretend database, which it must never touch. */
const jobsDatabase = (url: string) => ({ JOBS_DATABASE_URL: url, JOBS_DATABASE_HOST: new URL(url).hostname });
const SCRIPT_SECRETS = { STRIPE_SECRET_KEY: "sk_test_x", STRIPE_PUBLISHABLE_KEY: "pk_test_x", RESEND_API_KEY: "re_x", EMAIL_FROM: "a@example.com" };
const SCRIPT_INVOCATIONS = [[], ["--dry-run"], ["--live"]];

const LOCKED: [string, string][] = [["true", "JOBS_ONLY=true"], ["ture", "neither"], ["", "neither"], ["1", "neither"]];

test("JOBS_ONLY: unset or false is the main app, true is the jobs project, anything else is refused", () => {
  assert.equal(jobsOnlyMode({}), "app");
  for (const value of ["false", "FALSE", " false "]) assert.equal(jobsOnlyMode({ JOBS_ONLY: value }), "app", value);
  for (const value of ["true", "True", " true "]) assert.equal(jobsOnlyMode({ JOBS_ONLY: value }), "jobs", value);
  for (const value of ["", "ture", "yes", "1", "0", "on", "off"]) assert.throws(() => jobsOnlyMode({ JOBS_ONLY: value }), /neither "true" nor "false"/, value);
});

test("the app does not start in the jobs project, or with a mistyped JOBS_ONLY", async () => {
  for (const [value, reason] of LOCKED) {
    const result = await tsx("src/index.ts", { JOBS_ONLY: value, PORT: "0" });
    assert.equal(result.status, 1, `${value}: ${result.output}`);
    assert.match(result.output, /\[jobs-only\]/);
    assert.ok(result.output.includes(reason), result.output);
    assert.equal(connections, 0, value);
  }
});

test("without JOBS_ONLY the app starts as before: it goes on to the database", async () => {
  for (const value of [undefined, "false"]) {
    const result = await tsx("src/index.ts", { JOBS_ONLY: value, PORT: "1", SESSION_SECRET: "test" });
    assert.doesNotMatch(result.output, /jobs-only|JOBS_ONLY/);
    assert.ok(connections > 0, result.output);
  }
});

test("startup migrations and table creation are refused in the jobs project", async () => {
  process.env.JOBS_ONLY = "true";
  try {
    await assert.rejects(applyStartupMigrations(), /refusing to run the startup migrations/);
    await assert.rejects(createTableIfMissing("CREATE TABLE IF NOT EXISTS jobs_only_never (id int)"), /refusing to create a table/);
  } finally {
    delete process.env.JOBS_ONLY;
  }
  const { rows } = await pool.query("SELECT to_regclass('jobs_only_never') AS t");
  assert.equal(rows[0].t, null);
});

test("a migration script cannot even open the database in the jobs project", async () => {
  for (const [value] of LOCKED) {
    const result = await tsx("src/scripts/migrate-reputation-request-id.ts", { JOBS_ONLY: value });
    assert.notEqual(result.status, 0, value);
    assert.match(result.output, /JOBS_ONLY/);
    assert.equal(connections, 0, value);
  }
});

test("a schema push is refused before it connects", async () => {
  for (const [value] of LOCKED) {
    const result = await run("pnpm", ["run", "push-force"], { JOBS_ONLY: value, ALLOW_NON_TEST_DATABASE: "shareswap_test" }, dbDir);
    assert.notEqual(result.status, 0, value);
    assert.match(result.output, /JOBS_ONLY/);
    assert.equal(connections, 0, value);
  }
});

test("post-merge stops before installing or pushing in the jobs project, and is unchanged in the main one", async () => {
  const bin = mkdtempSync(path.join(os.tmpdir(), "post-merge-"));
  const calls = path.join(bin, "calls");
  writeFileSync(path.join(bin, "pnpm"), `#!/bin/sh\necho "$@" >> "${calls}"\n`);
  chmodSync(path.join(bin, "pnpm"), 0o755);
  const postMerge = (value: string | undefined) => run("bash", ["scripts/post-merge.sh"], { JOBS_ONLY: value, PATH: `${bin}:${process.env.PATH}` }, root);
  try {
    for (const [value, reason] of LOCKED) {
      const result = await postMerge(value);
      assert.equal(result.status, 1, `${value}: ${result.output}`);
      assert.ok(result.output.includes(reason), result.output);
      assert.equal(existsSync(calls), false, `${value}: nothing was run`);
    }
    for (const value of [undefined, "false", " False "]) {
      const result = await postMerge(value);
      assert.equal(result.status, 0, result.output);
      assert.match(readFileSync(calls, "utf8"), /install --frozen-lockfile\n--filter @workspace\/db run push-force/);
      rmSync(calls);
    }
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test("the scheduled script refuses to run unless JOBS_ONLY is true", async () => {
  const secrets = { ...SCRIPT_SECRETS, ...jobsDatabase(fakeUrl) };
  for (const value of [undefined, "false", "ture", ""]) {
    for (const args of [[], ["--dry-run"], ["--live"]]) {
      const result = await tsx("src/scripts/run-scheduled-jobs.ts", { ...secrets, JOBS_ONLY: value }, args);
      assert.equal(result.status, 1, `${value} ${args}: ${result.output}`);
      assert.match(result.output, /\[scheduled-jobs\] FATAL: .*JOBS_ONLY/);
      assert.equal(connections, 0, `${value} ${args}`);
    }
  }
});

test("without JOBS_DATABASE_URL or JOBS_DATABASE_HOST the script stops, and never falls back to DATABASE_URL", async () => {
  const both = jobsDatabase(fakeUrl);
  for (const name of ["JOBS_DATABASE_URL", "JOBS_DATABASE_HOST"]) {
    for (const value of [undefined, "  "]) {
      for (const args of SCRIPT_INVOCATIONS) {
        const result = await tsx("src/scripts/run-scheduled-jobs.ts", { ...SCRIPT_SECRETS, ...both, JOBS_ONLY: "true", [name]: value }, args);
        assert.equal(result.status, 1, `${name} ${args}: ${result.output}`);
        assert.match(result.output, new RegExp(`FATAL: missing required secret\\(s\\): ${name}\\.`));
        assert.equal(connections, 0, `${name} ${args}`);
      }
    }
  }
});

test("a database on another host than JOBS_DATABASE_HOST is refused before connecting, without printing the password", async () => {
  const url = new URL(fakeUrl);
  url.password = "s3cretpw";
  for (const args of SCRIPT_INVOCATIONS) {
    const env = { ...SCRIPT_SECRETS, JOBS_ONLY: "true", JOBS_DATABASE_URL: url.toString(), JOBS_DATABASE_HOST: "ep-holy-bonus.example.com" };
    const result = await tsx("src/scripts/run-scheduled-jobs.ts", env, args);
    assert.equal(result.status, 1, `${args}: ${result.output}`);
    assert.match(result.output, /FATAL: wrong database: .*127\.0\.0\.1.*ep-holy-bonus\.example\.com\. Nothing was run\./);
    assert.doesNotMatch(result.output, /s3cretpw|nobody|postgresql:\/\//);
    assert.equal(connections, 0, `${args}`);
  }
});

test("with the right host the script connects to JOBS_DATABASE_URL and prints the host and name", async () => {
  // DATABASE_URL is the real test database here, and JOBS_DATABASE_URL the counting one: only the second may be reached.
  const env = { ...SCRIPT_SECRETS, JOBS_ONLY: "true", DATABASE_URL: process.env.DATABASE_URL, ...jobsDatabase(fakeUrl) };
  const result = await tsx("src/scripts/run-scheduled-jobs.ts", env, ["--dry-run"]);
  assert.match(result.output, /\[scheduled-jobs\] database: host 127\.0\.0\.1, name shareswap_test\n/);
  assert.ok(connections > 0, result.output);
});

test("on a database the main app has not prepared, the script names what is missing and creates nothing", async () => {
  await pool.query("DROP SCHEMA IF EXISTS jobs_only_empty CASCADE");
  await pool.query("CREATE SCHEMA jobs_only_empty");
  try {
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set("options", "-c search_path=jobs_only_empty");
    const result = await tsx("src/scripts/run-scheduled-jobs.ts", { JOBS_ONLY: "true", ...jobsDatabase(url.toString()) }, ["--dry-run"]);
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /missing table rate_limit_store, table scheduled_job_runs, table job_switches/);
    assert.match(result.output, /Nothing was run/);
    assert.doesNotMatch(result.output, /request-expiry|handoff-deadlines/);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'jobs_only_empty'");
    assert.equal(rows[0].n, 0);
  } finally {
    await pool.query("DROP SCHEMA jobs_only_empty CASCADE");
  }
});

test("a run of the script sends the database no statement that changes its structure", async () => {
  // What the main app does at boot for the tables the script needs.
  await createTableIfMissing(RATE_LIMIT_STORE_SQL);
  await ensureScheduledJobRunsTable();
  await ensureJobSwitchesTable();
  await ensureCancellationRecord();
  const dir = mkdtempSync(path.join(os.tmpdir(), "statements-"));
  const log = path.join(dir, "statements.log");
  const preload = path.join(dir, "record.mjs");
  writeFileSync(preload, `
    import { createRequire } from "node:module";
    import { appendFileSync } from "node:fs";
    const pg = createRequire(${JSON.stringify(pathToFileURL(path.join(dbDir, "package.json")).href)})("pg");
    const query = pg.Client.prototype.query;
    pg.Client.prototype.query = function (first, ...rest) {
      appendFileSync(${JSON.stringify(log)}, String(first?.text ?? first).replace(/\\s+/g, " ") + "\\n");
      return query.call(this, first, ...rest);
    };
  `);
  try {
    // A report-only run: it loads the routes (where tables used to be created) and writes nothing other tests share.
    const result = await run(process.execPath, ["--import", "tsx", "--import", pathToFileURL(preload).href, "src/scripts/run-scheduled-jobs.ts", "--dry-run"], { JOBS_ONLY: "true", ...jobsDatabase(process.env.DATABASE_URL!) });
    assert.equal(result.status, 0, result.output);
    const statements = readFileSync(log, "utf8").split("\n").filter(Boolean);
    assert.ok(statements.some((s) => s.includes("item_requests")), "the recorder sees the script's queries");
    assert.deepEqual(statements.filter((s) => /^\s*(CREATE|ALTER|DROP|TRUNCATE)\b/i.test(s)), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
