#!/usr/bin/env bash
# Verifies proposed-migrations/031 (one active caption job per owner and image) on a throwaway
# local Postgres built from the restored dump's schema. Includes a real concurrency test: eight
# simultaneous submissions for one image must produce exactly one job.
# Usage: database/rls-verification/verify-active-job.sh <path to supabase-teaching-data>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-active-job.XXXXXX")"
cleanup() {
  "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf -- "$tmp"
}
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" \
  -o "-F -k $tmp -c listen_addresses='' -c max_connections=40" -w start >/dev/null || { cat "$tmp/postgres.log"; exit 1; }
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" -f "$here/seed.sql" \
  -f "$repo/proposed-migrations/031_one_active_caption_job_per_image.sql" >/dev/null

A=aaaaaaaa-0000-4000-8000-000000000001
B=bbbbbbbb-0000-4000-8000-000000000002
IMG_A=a1a1a1a1-0000-4000-8000-000000000001
IMG_B=b1b1b1b1-0000-4000-8000-000000000002
tasks() { echo "[{\"imageId\":\"$1\",\"humorFlavorId\":1,\"captionCount\":1,\"steps\":[{\"step\":{\"id\":1}}]}]"; }
submit() { # user key image request -> the job ID, or the first error line
  local out
  out=$(psql -At -c "SET ROLE service_role; SELECT public.submit_caption_generation_job('$1', NULL, '$2', '$4'::jsonb, '$(tasks "$3")'::jsonb)" 2>&1) || true
  printf '%s\n' "$out" | grep -v '^CONTEXT\|^PL/pgSQL\|^SET$' | head -1
}
pass=0; fail=0
expect() { if [[ "$2" == $3 ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1 (got: $2)"; fi; }

first=$(submit $A k1 $IMG_A '{"imageId":"x","contextSnapshots":{"x":"one"}}')
expect "first job for an image is created" "$first" "????????-????-????-????-????????????"
expect "a second job for the same image is refused" "$(submit $A k2 $IMG_A '{"imageId":"x"}')" "*generation_in_progress*"
expect "retrying the same request returns the same job" "$(submit $A k1 $IMG_A '{"imageId":"x","contextSnapshots":{"x":"changed"}}')" "$first"
expect "reusing the key with different inputs is refused" "$(submit $A k1 $IMG_A '{"imageId":"y"}')" "*different inputs*"
expect "another user's job does not block this user" "$(submit $B k1 $IMG_A '{"imageId":"x"}')" "????????-????-????-????-????????????"
psql -c "UPDATE public.caption_generation_tasks SET status = 'completed' WHERE job_id = '$first'"
expect "a new job is allowed once the first is done" "$(submit $A k3 $IMG_A '{"imageId":"x"}')" "????????-????-????-????-????????????"

for n in 1 2 3 4 5 6 7 8; do submit $A "race-$n" $IMG_B '{"imageId":"b"}' > "$tmp/race-$n" & done
wait
created=$(cat "$tmp"/race-* | grep -cE '^[0-9a-f-]{36}$' || true)
refused=$(cat "$tmp"/race-* | grep -c generation_in_progress || true)
expect "eight simultaneous submissions create exactly one job" "$created/$refused" "1/7"
expect "the database holds exactly one active job for that image" "$(psql -At -c "SELECT count(DISTINCT job_id) FROM public.caption_generation_tasks WHERE image_id = '$IMG_B' AND status IN ('queued','running')")" "1"

for n in 1 2 3 4 5 6; do submit $A same-key $IMG_B '{"imageId":"b2"}' > "$tmp/same-$n" & done
wait
expect "simultaneous retries of one request agree on one answer" "$(cat "$tmp"/same-* | sort -u | wc -l | tr -d ' ')" "1"
echo "Active-job verification: $pass passed, $fail failed."
[ "$fail" = 0 ]
