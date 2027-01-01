import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tzRestartDirectory, tzRulesDirectory } from "./tz-rules.js";

const here = fileURLToPath(import.meta.url);
const committed = tzRulesDirectory(here)!;

test("only an entry point on older rules, with none chosen, restarts with the committed files", () => {
  assert.ok(committed.endsWith(path.join("tzdata", "2026e")));
  assert.equal(tzRestartDirectory("/app/dist/run-scheduled-jobs.mjs", "2026a", {}, here), committed);
  assert.equal(tzRestartDirectory("/app/src/index.ts", "2025b", {}, here), committed);
  assert.equal(tzRestartDirectory("/app/dist/index.mjs", "2026e", {}, here), null);
  assert.equal(tzRestartDirectory("/app/dist/index.mjs", "2027a", {}, here), null);
  assert.equal(tzRestartDirectory("/app/dist/index.mjs", "2026a", { ICU_TIMEZONE_FILES_DIR: "tzdata/2026e" }, here), null);
  assert.equal(tzRestartDirectory("/app/src/some.test.ts", "2026a", {}, here), null);
});

test("a script started without the setting ends up on the current rules, whatever its Node ships", () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "tz-rules-"));
  const entry = path.join(folder, "run-scheduled-jobs.ts");
  writeFileSync(entry, `import ${JSON.stringify(pathToFileURL(path.join(path.dirname(here), "tz-rules.ts")).href)};
console.log(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Vancouver", timeZoneName: "longOffset" }).format(new Date("2027-01-15T12:00:00Z")), process.argv[2]);
`);
  const env = { ...process.env };
  delete env.ICU_TIMEZONE_FILES_DIR;
  const run = spawnSync(process.execPath, [...process.execArgv.filter((a) => !a.startsWith("--test")), entry, "--dry-run"], { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /GMT-07:00 --dry-run/);
});
