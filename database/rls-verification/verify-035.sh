#!/usr/bin/env bash
# Verifies proposed migration 035 (get_my_generation_quality_metrics) on a throwaway local Postgres
# built from the restored schema, with 030-032 and 034 applied first. Private socket, no TCP.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
m="$(cd "$here/../../proposed-migrations" && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-035.XXXXXX")"
cleanup() { "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$tmp"; }
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" -o "-F -k $tmp -c listen_addresses=''" -w start >/dev/null
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" -f "$here/seed.sql" >/dev/null
psql -f "$m/030_secure_caption_pipeline_access.sql" -f "$m/031_one_active_caption_job_per_image.sql" \
  -f "$m/032_enable_captions_rls.sql" -f "$m/034_get_my_generation_metrics.sql" >/dev/null
pre=$(psql -At -F '|' -f "$m/preflight_035_readonly.sql")
metrics_before=$(psql -At -c "SELECT md5(pg_get_functiondef('public.get_my_generation_metrics()'::regprocedure))")

A=aaaaaaaa-0000-4000-8000-000000000001
B=bbbbbbbb-0000-4000-8000-000000000002
I=a1a1a1a1-0000-4000-8000-000000000001
psql >/dev/null <<SQL
INSERT INTO public.humor_flavors (id, slug) VALUES (2, 'flavor-2'), (3, 'flavor-3');
CREATE FUNCTION pg_temp.job(id uuid, owner uuid, request jsonb, created timestamptz) RETURNS void LANGUAGE sql AS
  \$\$ INSERT INTO public.caption_generation_jobs (id, user_id, request, created_at) VALUES (id, owner, request, created) \$\$;
CREATE FUNCTION pg_temp.task(job uuid, flavor bigint, status text, finished timestamptz) RETURNS void LANGUAGE sql AS
  \$\$ INSERT INTO public.caption_generation_tasks (job_id, image_id, humor_flavor_id, caption_request_id,
       llm_prompt_chain_id, steps, status, updated_at) VALUES (job, '$I', flavor, 1, 1, '[{"step":{"id":1}}]', status, finished) \$\$;
-- User A. Latencies of qualifying jobs: 10, 20, 30, 40, 100 seconds.
SELECT pg_temp.job('10000000-0000-4000-8000-000000000001', '$A', '{"contextSnapshots":{}}', '2026-11-20 10:00:00+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000001', 1, 'completed', '2026-11-20 10:00:10+00');
-- J2: three flavors; the job finishes when the last one does (20 s), not the first
SELECT pg_temp.job('10000000-0000-4000-8000-000000000002', '$A', '{"contextSnapshots":{}}', '2026-11-20 11:00:00+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000002', 1, 'completed', '2026-11-20 11:00:05+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000002', 2, 'completed', '2026-11-20 11:00:20+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000002', 3, 'completed', '2026-11-20 11:00:12+00');
-- J3: partial (one flavor failed last, at 30 s): counted
SELECT pg_temp.job('10000000-0000-4000-8000-000000000003', '$A', '{"contextSnapshots":{}}', '2026-11-20 12:00:00+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000003', 1, 'completed', '2026-11-20 12:00:07+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000003', 2, 'failed', '2026-11-20 12:00:30+00');
SELECT pg_temp.job('10000000-0000-4000-8000-000000000004', '$A', '{"contextSnapshots":{}}', '2026-11-20 13:00:00+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000004', 1, 'completed', '2026-11-20 13:00:40+00');
SELECT pg_temp.job('10000000-0000-4000-8000-000000000005', '$A', '{"contextSnapshots":{}}', '2026-11-20 14:00:00+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000005', 1, 'completed', '2026-11-20 14:01:40+00');
-- Excluded: every task failed (500 s), one task still running (900 s), no tasks,
-- an imported historical job (no contextSnapshots, 700 s)
SELECT pg_temp.job('10000000-0000-4000-8000-000000000006', '$A', '{"contextSnapshots":{}}', '2026-11-20 15:00:00+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000006', 1, 'failed', '2026-11-20 15:08:20+00');
SELECT pg_temp.job('10000000-0000-4000-8000-000000000007', '$A', '{"contextSnapshots":{}}', '2026-11-20 16:00:00+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000007', 1, 'completed', '2026-11-20 16:00:05+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000007', 2, 'running', '2026-11-20 16:15:00+00');
SELECT pg_temp.job('10000000-0000-4000-8000-000000000008', '$A', '{"contextSnapshots":{}}', '2026-11-20 17:00:00+00');
SELECT pg_temp.job('10000000-0000-4000-8000-000000000009', '$A', '{"imageId":"x","topics":[]}', '2026-11-20 18:00:00+00');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000009', 1, 'completed', '2026-11-20 18:11:40+00');
-- User B: one job of 999 s
SELECT pg_temp.job('20000000-0000-4000-8000-000000000001', '$B', '{"contextSnapshots":{}}', '2026-11-20 10:00:00+00');
SELECT pg_temp.task('20000000-0000-4000-8000-000000000001', 1, 'completed', '2026-11-20 10:16:39+00');
SQL
counts() { psql -At -c "SELECT (SELECT count(*) FROM public.caption_generation_jobs) || '/' || (SELECT count(*) FROM public.caption_generation_tasks)"; }
rows_before=$(counts)
psql -f "$m/035_get_my_generation_quality_metrics.sql" >/dev/null

as_user() { # role uid timezone -> one pipe-separated row (or the error)
  psql -At -F '|' -c "SET TIME ZONE '$3'; SET request.jwt.claim.sub = '$2'; SET request.jwt.claims = '{\"sub\":\"$2\",\"role\":\"$1\"}'; SET ROLE $1; SELECT * FROM public.get_my_generation_quality_metrics();" 2>&1 | tail -1
}
pass=0; fail=0
expect() { if [[ "$2" == $3 ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; echo "     got: $2"; fi; }
same() { if [[ "$2" == "$3" ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; echo "     got: $2"; echo "    want: $3"; fi; }

expect "preflight passes before 035" "$(grep -c MISMATCH <<<"$pre" || true)" "0"
a=$(as_user authenticated $A UTC)
same "median and P90 of 10, 20, 30, 40, 100 s, from 5 jobs" "$a" "5|30.0|76.0"
expect "the population matches 034's jobs with captions" \
  "$(psql -At -c "SET request.jwt.claim.sub = '$A'; SET request.jwt.claims = '{\"sub\":\"$A\",\"role\":\"authenticated\"}'; SET ROLE authenticated; SELECT jobs_with_captions FROM public.get_my_generation_metrics()")" "5"
same "the session timezone does not change it" "$(as_user authenticated $A Pacific/Kiritimati)" "$a"
same "another user sees only their own job" "$(as_user authenticated $B UTC)" "1|999.0|999.0"
same "a signed-in caller with no user id gets no jobs and no latency" \
  "$(psql -At -F '|' -c "SET ROLE authenticated; SELECT latency_jobs, median_latency_seconds IS NULL, p90_latency_seconds IS NULL FROM public.get_my_generation_quality_metrics();")" "0|t|t"
expect "signed-out visitors cannot call it" "$(as_user anon $A UTC)" "*permission denied*"
expect "PUBLIC (no role grant) cannot call it" \
  "$(psql -At -c "CREATE ROLE nobody_035; SET ROLE nobody_035; SELECT * FROM public.get_my_generation_quality_metrics();" 2>&1 | tail -1)" "*permission denied*"
expect "signed-in users still cannot read the job tables directly" \
  "$(psql -At -c "SET ROLE authenticated; SELECT count(*) FROM public.caption_generation_tasks" 2>&1 | tail -1)" "*permission denied*"
same "returns only an integer and two numbers" \
  "$(psql -At -c "SELECT string_agg(format_type(t, NULL), ',' ORDER BY ord) FROM pg_proc, unnest(proallargtypes) WITH ORDINALITY u(t, ord) WHERE oid = 'public.get_my_generation_quality_metrics()'::regprocedure")" \
  "integer,numeric,numeric"
same "034 is untouched" "$(psql -At -c "SELECT md5(pg_get_functiondef('public.get_my_generation_metrics()'::regprocedure))")" "$metrics_before"
ver=$(psql -At -F '|' -f "$m/verify_035_readonly.sql")
expect "read-only verification passes" "$(grep -c MISMATCH <<<"$ver" || true)|$(grep -c '|ok$' <<<"$ver")" "0|13"
psql -f "$m/035_rollback.sql" >/dev/null
expect "rollback removes only this function" \
  "$(psql -At -c "SELECT (to_regprocedure('public.get_my_generation_quality_metrics()') IS NULL)::text || '/' || (to_regprocedure('public.get_my_generation_metrics()') IS NOT NULL)::text")" "true/true"
same "035 and its rollback leave every job and task" "$(counts)" "$rows_before"
echo "035 verification: $pass passed, $fail failed."
[ "$fail" = 0 ]
