#!/usr/bin/env bash
# Applies 030, 031 and 032 in order, reports exactly which access-control entries each changes,
# then runs the rollbacks in reverse and checks the state matches the original exactly.
# Throwaway local Postgres from the dump's schema; private socket, no TCP, nothing remote.
# Usage: database/rls-verification/verify-rollback.sh <path to supabase-teaching-data>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
m="$(cd "$here/../../proposed-migrations" && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-rollback.XXXXXX")"
cleanup() { "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$tmp"; }
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" -o "-F -k $tmp -c listen_addresses=''" -w start >/dev/null
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" >/dev/null
snap() { psql -At -F $'\t' -f "$m/snapshot_access_state.sql" > "$tmp/$1.tsv"; }
changes() { # label before after
  local n; n=$(diff "$tmp/$2.tsv" "$tmp/$3.tsv" | grep -c '^[<>]' || true)
  echo "== $1: $n changed entries"
  diff "$tmp/$2.tsv" "$tmp/$3.tsv" | grep '^[<>]' | sed -e 's/^</  before:/' -e 's/^>/  after: /' | cut -c1-170 || true
}
snap s0
psql -f "$m/030_secure_caption_pipeline_access.sql" >/dev/null; snap s1; changes "030" s0 s1
psql -f "$m/031_one_active_caption_job_per_image.sql" >/dev/null; snap s2; changes "031" s1 s2
psql -f "$m/032_enable_captions_rls.sql" >/dev/null; snap s3; changes "032" s2 s3
psql -f "$m/032_rollback.sql" >/dev/null; snap r2
psql -f "$m/031_rollback.sql" >/dev/null; snap r1
psql -f "$m/030_rollback.sql" >/dev/null; snap r0
ok=0
for pair in "s2 r2 032" "s1 r1 031" "s0 r0 030"; do
  set -- $pair
  if cmp -s "$tmp/$1.tsv" "$tmp/$2.tsv"; then echo "ok   rollback of $3 restores the exact prior state"; else
    echo "FAIL rollback of $3:"; diff "$tmp/$1.tsv" "$tmp/$2.tsv" | head -20; ok=1; fi
done
echo "Entries in the snapshot: $(wc -l < "$tmp/s0.tsv" | tr -d ' ')"
exit $ok
