#!/usr/bin/env bash
# Runs migration and transactional invariants against an isolated local Postgres.
set -euo pipefail
caption_repo="$(cd "$(dirname "$0")/.." && pwd)"
caption_pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
caption_tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-caption-jobs.XXXXXX")"
cleanup() {
  "$caption_pg_bin/pg_ctl" -D "$caption_tmp/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$caption_tmp"
}
trap cleanup EXIT
"$caption_pg_bin/initdb" -D "$caption_tmp/data" -A trust --no-locale -U postgres >/dev/null
# A private Unix socket, with TCP disabled, avoids touching an existing server.
"$caption_pg_bin/pg_ctl" -D "$caption_tmp/data" -l "$caption_tmp/postgres.log" \
  -o "-F -k $caption_tmp -c listen_addresses=''" -w start >/dev/null || {
    cat "$caption_tmp/postgres.log"
    exit 1
  }
"$caption_pg_bin/psql" -X -h "$caption_tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -f "$caption_repo/database/tests/caption_jobs_fixture.sql" \
  -f "$caption_repo/database/migrations/012_backfill_machine_attribution.sql" \
  -f "$caption_repo/database/migrations/011_create_caption_generation_jobs.sql" \
  -f "$caption_repo/database/migrations/012_backfill_machine_attribution.sql" \
  -f "$caption_repo/database/tests/caption_jobs.sql"
