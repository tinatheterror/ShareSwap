/**
 * Every process that works with dates must use the current time zone rules: since tz 2026e, America/Vancouver stays on UTC-7 all year, and
 * a Node with older rules reads every winter deadline an hour late. The newer rule files are committed (api-server/tzdata) and Node takes
 * them from ICU_TIMEZONE_FILES_DIR, but it reads that before any of our code runs. So an entry point started without it restarts itself,
 * in the same process, with it set. That way the rules do not depend on how a deployment's run command was typed (the Scheduled
 * Deployment runs `node …/run-scheduled-jobs.mjs` with nothing else).
 *
 * Imported first by src/index.ts and src/scripts/run-scheduled-jobs.ts. It does nothing when either is imported by something else.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REQUIRED_TZ_RULES = "2026e";

/** The committed rule files, found by walking up from `from` (works from src/, dist/ and the e2e build folder). */
export function tzRulesDirectory(from: string): string | null {
  for (let dir = path.dirname(from); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const candidate = path.join(dir, "tzdata", REQUIRED_TZ_RULES);
    if (existsSync(path.join(candidate, "zoneinfo64.res"))) return candidate;
  }
  return null;
}

const ENTRY_POINT = /(^|[\\/])(index|run-scheduled-jobs)\.(ts|mjs|js)$/;

/** The directory to restart with, or null when this process is fine as it is (or is not one of the entry points). */
export function tzRestartDirectory(
  entry: string | undefined,
  rules: string | undefined,
  env: { ICU_TIMEZONE_FILES_DIR?: string },
  from: string,
): string | null {
  if (!entry || !ENTRY_POINT.test(entry)) return null;
  if (env.ICU_TIMEZONE_FILES_DIR || (rules ?? "") >= REQUIRED_TZ_RULES) return null;
  return tzRulesDirectory(from);
}

const directory = tzRestartDirectory(process.argv[1], process.versions.tz, process.env, fileURLToPath(import.meta.url));
if (directory) {
  const execve = (process as unknown as { execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => never }).execve;
  if (execve) {
    execve(process.execPath, [process.execPath, ...process.execArgv, ...process.argv.slice(1)], { ...process.env, ICU_TIMEZONE_FILES_DIR: directory });
  } else {
    console.error(`[tz-rules] running on tz database ${process.versions.tz}; set ICU_TIMEZONE_FILES_DIR=${directory} for this process`);
  }
}
