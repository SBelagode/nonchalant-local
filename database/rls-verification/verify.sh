#!/usr/bin/env bash
# Verifies proposed-migrations/030 on a throwaway local Postgres built from the restored dump's
# schema (no data rows). Nothing remote is contacted: the server uses a private Unix socket with
# TCP disabled, and everything is deleted on exit.
# Usage: database/rls-verification/verify.sh <path to supabase-teaching-data>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-rls.XXXXXX")"
cleanup() {
  "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" \
  -o "-F -k $tmp -c listen_addresses=''" -w start >/dev/null || { cat "$tmp/postgres.log"; exit 1; }
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" -f "$here/seed.sql" -f "$here/checks.sql" >/dev/null
migrations="$repo/proposed-migrations"
psql -c "UPDATE verify.checks SET before_outcome = verify.run(role, sub, kind, sql)"
psql -f "${MIGRATION_030:-$migrations/030_secure_caption_pipeline_access.sql}" >/dev/null
psql -c "UPDATE verify.checks SET after030_outcome = verify.run(role, sub, kind, sql)"
psql -f "${MIGRATION_032:-$migrations/032_enable_captions_rls.sql}" >/dev/null
psql -c "UPDATE verify.checks SET after_outcome = verify.run(role, sub, kind, sql)"
mark() { echo "CASE WHEN verify.meets($1, $2) THEN $2 ELSE $2 || ' FAIL(want ' || $1 || ')' END"; }
psql -P pager=off -c "SELECT area, label,
    $(mark before_expect before_outcome) AS before,
    $(mark after030_expect after030_outcome) AS after_030,
    $(mark after_expect after_outcome) AS after_032
  FROM verify.checks ORDER BY area DESC, id"
failures=$(psql -At -c "SELECT count(*) FROM verify.checks WHERE NOT verify.meets(before_expect, before_outcome)
  OR NOT verify.meets(after030_expect, after030_outcome) OR NOT verify.meets(after_expect, after_outcome)")
total=$(psql -At -c "SELECT count(*) FROM verify.checks")
echo "RLS verification: $((total - failures))/$total checks met their expectations before, after 030 and after 032."
[ "$failures" = 0 ]
