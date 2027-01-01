// Imported by src/index.ts before anything else that could reach the database: the app never starts in the jobs project (JOBS_ONLY=true),
// or with a JOBS_ONLY it cannot read. The database module refuses too; this says so in one plain line.
import { assertNotJobsOnly } from "@workspace/db/jobs-only";

try {
  assertNotJobsOnly("start the app");
} catch (error) {
  console.error(`[jobs-only] ${(error as Error).message}`);
  process.exit(1);
}
