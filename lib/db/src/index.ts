import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema";
import { assertDatabaseAccessAllowed } from "./jobs-only";
import { enforceTestDatabase, isTestProcess } from "./test-database-guard";

const { Pool } = pg;

// Tests and e2e runs may only use a database approved for them (see test-database-guard.ts).
if (isTestProcess(process.env)) enforceTestDatabase(process.env);

// In the jobs project (JOBS_ONLY=true) only the scheduled script gets a connection (see jobs-only.ts).
assertDatabaseAccessAllowed(process.env);

if (!process.env.DATABASE_URL) {
  throw new Error(
    "DATABASE_URL must be set. Did you forget to provision a database?",
  );
}

export const pool = new Pool({ connectionString: process.env.DATABASE_URL });
export const db = drizzle(pool, { schema });

export * from "./schema";
export * from "./currency";
