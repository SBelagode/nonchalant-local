#!/usr/bin/env bash
# Verifies proposed migration 034 (get_my_generation_metrics) on a throwaway local Postgres built
# from the restored schema, with 030-032 applied first as they are live. Private socket, no TCP.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
m="$(cd "$here/../../proposed-migrations" && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-034.XXXXXX")"
cleanup() { "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$tmp"; }
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" -o "-F -k $tmp -c listen_addresses=''" -w start >/dev/null
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" -f "$here/seed.sql" >/dev/null
psql -f "$m/030_secure_caption_pipeline_access.sql" -f "$m/031_one_active_caption_job_per_image.sql" \
  -f "$m/032_enable_captions_rls.sql" >/dev/null
pre=$(psql -At -F '|' -f "$m/preflight_034_readonly.sql")

A=aaaaaaaa-0000-4000-8000-000000000001
B=bbbbbbbb-0000-4000-8000-000000000002
psql >/dev/null <<SQL
INSERT INTO public.humor_flavors (id, slug) VALUES (2, 'flavor-2'), (3, 'flavor-3');
INSERT INTO public.images (id, url, profile_id, is_common_use, is_public) VALUES
  ('a3a3a3a3-0000-4000-8000-000000000003', 'http://127.0.0.1:4020/local-images/content/a3', '$A', false, false),
  ('a4a4a4a4-0000-4000-8000-000000000004', 'http://127.0.0.1:4020/local-images/content/a4', '$A', false, false),
  ('a5a5a5a5-0000-4000-8000-000000000005', 'http://127.0.0.1:4020/local-images/content/a5', '$A', false, false);
CREATE FUNCTION pg_temp.utc_day(days int, at_time interval) RETURNS timestamptz LANGUAGE sql AS
  \$\$ SELECT (((now() AT TIME ZONE 'UTC')::date - days) + at_time) AT TIME ZONE 'UTC' \$\$;
CREATE FUNCTION pg_temp.job(id uuid, owner uuid, request jsonb, created timestamptz) RETURNS void LANGUAGE sql AS
  \$\$ INSERT INTO public.caption_generation_jobs (id, user_id, request, created_at) VALUES (id, owner, request, created) \$\$;
CREATE FUNCTION pg_temp.task(job uuid, image uuid, flavor bigint, status text) RETURNS void LANGUAGE sql AS
  \$\$ INSERT INTO public.caption_generation_tasks (job_id, image_id, humor_flavor_id, caption_request_id,
       llm_prompt_chain_id, steps, status) VALUES (job, image, flavor, 1, 1, '[{"step":{"id":1}}]', status) \$\$;
-- User A
-- J1 complete, two tasks, real nudge, today 00:00:00 UTC
SELECT pg_temp.job('10000000-0000-4000-8000-000000000001', '$A', '{"imageId":"a1","contextSnapshots":{"a1a1a1a1-0000-4000-8000-000000000001":"Exam week"}}', pg_temp.utc_day(0, '0 seconds'));
SELECT pg_temp.task('10000000-0000-4000-8000-000000000001', 'a1a1a1a1-0000-4000-8000-000000000001', 1, 'completed');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000001', 'a1a1a1a1-0000-4000-8000-000000000001', 2, 'completed');
-- J2 partial (one flavor failed), whitespace nudge, yesterday 23:59:59 UTC: regenerates a1
SELECT pg_temp.job('10000000-0000-4000-8000-000000000002', '$A', '{"contextSnapshots":{"a1a1a1a1-0000-4000-8000-000000000001":" \t\n "}}', pg_temp.utc_day(1, '23:59:59'));
SELECT pg_temp.task('10000000-0000-4000-8000-000000000002', 'a1a1a1a1-0000-4000-8000-000000000001', 1, 'completed');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000002', 'a1a1a1a1-0000-4000-8000-000000000001', 2, 'failed');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000002', 'a1a1a1a1-0000-4000-8000-000000000001', 3, 'completed');
-- J3 failed: every task failed, nudge present: excluded
SELECT pg_temp.job('10000000-0000-4000-8000-000000000003', '$A', '{"contextSnapshots":{"a3a3a3a3-0000-4000-8000-000000000003":"Nope"}}', pg_temp.utc_day(0, '12:00'));
SELECT pg_temp.task('10000000-0000-4000-8000-000000000003', 'a3a3a3a3-0000-4000-8000-000000000003', 1, 'failed');
-- J4 pending: one task still queued: excluded
SELECT pg_temp.job('10000000-0000-4000-8000-000000000004', '$A', '{"contextSnapshots":{"a3a3a3a3-0000-4000-8000-000000000003":"Later"}}', pg_temp.utc_day(0, '12:00'));
SELECT pg_temp.task('10000000-0000-4000-8000-000000000004', 'a3a3a3a3-0000-4000-8000-000000000003', 1, 'completed');
SELECT pg_temp.task('10000000-0000-4000-8000-000000000004', 'a3a3a3a3-0000-4000-8000-000000000003', 2, 'queued');
-- J5 complete, null (cleared) nudge, six UTC days ago
SELECT pg_temp.job('10000000-0000-4000-8000-000000000005', '$A', '{"contextSnapshots":{"a4a4a4a4-0000-4000-8000-000000000004":null}}', pg_temp.utc_day(6, '12:00'));
SELECT pg_temp.task('10000000-0000-4000-8000-000000000005', 'a4a4a4a4-0000-4000-8000-000000000004', 1, 'completed');
-- J6 complete, empty-string nudge, seven UTC days ago: counted in KPIs, outside the chart
SELECT pg_temp.job('10000000-0000-4000-8000-000000000006', '$A', '{"contextSnapshots":{"a5a5a5a5-0000-4000-8000-000000000005":""}}', pg_temp.utc_day(7, '23:59:59'));
SELECT pg_temp.task('10000000-0000-4000-8000-000000000006', 'a5a5a5a5-0000-4000-8000-000000000005', 1, 'completed');
-- J7 has no tasks: excluded
SELECT pg_temp.job('10000000-0000-4000-8000-000000000007', '$A', '{"contextSnapshots":{}}', pg_temp.utc_day(0, '12:00'));
-- H1 imported historical job (no contextSnapshots), complete, for user A: excluded
SELECT pg_temp.job('10000000-0000-4000-8000-000000000008', '$A', '{"imageId":"a4","topics":[]}', pg_temp.utc_day(0, '12:00'));
SELECT pg_temp.task('10000000-0000-4000-8000-000000000008', 'a4a4a4a4-0000-4000-8000-000000000004', 1, 'completed');
-- User B: one complete nudged job
SELECT pg_temp.job('20000000-0000-4000-8000-000000000001', '$B', '{"contextSnapshots":{"b1b1b1b1-0000-4000-8000-000000000002":"Mine"}}', pg_temp.utc_day(2, '08:00'));
SELECT pg_temp.task('20000000-0000-4000-8000-000000000001', 'b1b1b1b1-0000-4000-8000-000000000002', 1, 'completed');
SQL
psql -f "$m/034_get_my_generation_metrics.sql" >/dev/null

as_user() { # role uid timezone -> one pipe-separated row (or the error)
  psql -At -F '|' -c "SET TIME ZONE '$3'; SET request.jwt.claim.sub = '$2'; SET request.jwt.claims = '{\"sub\":\"$2\",\"role\":\"$1\"}'; SET ROLE $1; SELECT * FROM public.get_my_generation_metrics();" 2>&1 | tail -1
}
days() { psql -At -c "SELECT string_agg(to_char((now() AT TIME ZONE 'UTC')::date - n, 'YYYY-MM-DD'), ',' ORDER BY n DESC) FROM generate_series(0, 6) n"; }
pass=0; fail=0
expect() { if [[ "$2" == $3 ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; echo "     got: $2"; fi; }
# Literal comparison, for values such as JSON whose brackets would act as a pattern.
same() { if [[ "$2" == "$3" ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; echo "     got: $2"; echo "    want: $3"; fi; }

expect "preflight passes before 034" "$(grep -c MISMATCH <<<"$pre" || true)" "0"
a=$(as_user authenticated $A UTC)
IFS='|' read -r jobs nudged nudge_pct images regen regen_pct daily <<<"$a"
expect "jobs with captions: complete + partial, once each, local only" "$jobs" "4"
expect "nudge usage: only a non-blank snapshot counts (1 of 4)" "$nudged|$nudge_pct" "1|25.0"
expect "images regenerated: a1 has two qualifying jobs (1 of 3 images)" "$images|$regen|$regen_pct" "3|1|33.3"
expected_daily=$(psql -At -c "SELECT jsonb_agg(jsonb_build_object('day', to_char(d, 'YYYY-MM-DD'), 'jobs', CASE n WHEN 0 THEN 1 WHEN 1 THEN 1 WHEN 6 THEN 1 ELSE 0 END) ORDER BY d)::text FROM (SELECT (now() AT TIME ZONE 'UTC')::date - n AS d, n FROM generate_series(0, 6) n) x")
same "seven UTC days, zero-filled, midnight boundaries on the right days" "$daily" "$expected_daily"
expect "the chart covers the same population as the KPIs (3 in window + 1 older)" \
  "$(psql -At -c "SELECT sum((e->>'jobs')::int) FROM jsonb_array_elements('$daily'::jsonb) e")" "3"
expect "daily entries contain only day and jobs" \
  "$(psql -At -c "SELECT string_agg(DISTINCT k, ',' ORDER BY k) FROM jsonb_array_elements('$daily'::jsonb) e, jsonb_object_keys(e) k")" "day,jobs"
same "same answer when the session timezone is UTC+14" "$(as_user authenticated $A Pacific/Kiritimati)" "$a"
same "same answer when the session timezone is UTC-8" "$(as_user authenticated $A America/Los_Angeles)" "$a"
expect "another user sees only their own job" "$(as_user authenticated $B UTC | cut -d'|' -f1-6)" "1|1|100.0|1|0|0.0"
expect "a signed-in caller with no user id gets zeros and empty percentages" \
  "$(psql -At -F '|' -c "SET ROLE authenticated; SELECT jobs_with_captions, nudge_usage_percent IS NULL, images_regenerated_percent IS NULL, jsonb_array_length(daily_jobs) FROM public.get_my_generation_metrics();")" "0|t|t|7"
expect "signed-out visitors cannot call it" "$(as_user anon $A UTC)" "*permission denied*"
expect "signed-in users still cannot read the job tables directly" \
  "$(psql -At -c "SET ROLE authenticated; SELECT count(*) FROM public.caption_generation_jobs" 2>&1 | tail -1)" "*permission denied*"
expect "no text column beyond the daily counts" \
  "$(psql -At -c "SELECT string_agg(format_type(t, NULL), ',' ORDER BY ord) FROM pg_proc, unnest(proallargtypes) WITH ORDINALITY u(t, ord) WHERE oid = 'public.get_my_generation_metrics()'::regprocedure")" \
  "integer,integer,numeric,integer,integer,numeric,jsonb"
ver=$(psql -At -F '|' -f "$m/verify_034_readonly.sql")
expect "read-only verification passes" "$(grep -c MISMATCH <<<"$ver" || true)|$(grep -c '|ok$' <<<"$ver")" "0|13"
psql -f "$m/034_rollback.sql" >/dev/null
expect "rollback removes the function" "$(psql -At -c "SELECT to_regprocedure('public.get_my_generation_metrics()') IS NULL")" "t"
expect "rollback leaves every job and task" "$(psql -At -c "SELECT (SELECT count(*) FROM public.caption_generation_jobs) || '/' || (SELECT count(*) FROM public.caption_generation_tasks)")" "10/12"
echo "034 verification: $pass passed, $fail failed."
[ "$fail" = 0 ]
