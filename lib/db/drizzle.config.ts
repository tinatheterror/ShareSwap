import { defineConfig } from "drizzle-kit";
import path from "path";
import * as schema from "./src/schema";
import { managedTableNames } from "./src/managed-tables";
import { assertDestructiveDatabaseAllowed } from "./src/test-database-guard";
import { assertNotJobsOnly } from "./src/jobs-only";

// Before anything else: the jobs project holds the production DATABASE_URL and must never change its structure.
assertNotJobsOnly("push the database schema");

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

// drizzle-kit push --force applies every drop and data-loss statement without asking. Only against a clearly named test database
// (or one confirmed with ALLOW_NON_TEST_DATABASE=<its name>).
assertDestructiveDatabaseAllowed("run drizzle-kit (push can drop tables and columns)");

export default defineConfig({
  schema: path.join(__dirname, "./src/schema/index.ts"),
  dialect: "postgresql",
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
  // Only the tables the schema declares. Tables the app creates at runtime are not in the schema, and
  // push (with or without --force) would otherwise drop them. See src/managed-tables.ts.
  tablesFilter: managedTableNames(schema),
});
