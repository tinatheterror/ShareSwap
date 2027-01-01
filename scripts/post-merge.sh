#!/bin/bash
set -e
# The jobs project (JOBS_ONLY=true) holds the production DATABASE_URL: this script pushes the schema, so it must not run there.
# Same rule as lib/db/src/jobs-only.ts: unset or false is the main project; true, and anything unrecognised, stops here.
if [ -n "${JOBS_ONLY+set}" ]; then
  jobs_only="${JOBS_ONLY#"${JOBS_ONLY%%[![:space:]]*}"}"
  jobs_only="${jobs_only%"${jobs_only##*[![:space:]]}"}"
  case "${jobs_only,,}" in
    false) ;;
    true) echo "post-merge: JOBS_ONLY=true, refusing to install or push the database schema in the jobs project." >&2; exit 1 ;;
    *) echo "post-merge: JOBS_ONLY is \"$JOBS_ONLY\", which is neither true nor false. Refusing to run." >&2; exit 1 ;;
  esac
fi
export CI=true
pnpm install --frozen-lockfile
# This syncs the workspace's own development database, which is not a test database, so the destructive-script guard
# (lib/db/src/test-database-guard.ts) is confirmed here for exactly that database name and nothing else.
export ALLOW_NON_TEST_DATABASE="$(node -e 'process.stdout.write(decodeURIComponent(new URL(process.env.DATABASE_URL).pathname.slice(1)))')"
pnpm --filter @workspace/db run push-force
