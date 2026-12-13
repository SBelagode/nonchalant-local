#!/usr/bin/env bash
# Verifies proposed migration 033 on a throwaway local Postgres built from the restored schema,
# reproducing the live state: a Google gemini-2.5-flash row, rows up to id 19, sequence at 15.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
m="$(cd "$here/../../proposed-migrations" && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-033.XXXXXX")"
cleanup() { "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$tmp"; }
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" -o "-F -k $tmp -c listen_addresses=''" -w start >/dev/null
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" -f "$here/seed.sql" >/dev/null
psql >/dev/null <<'SQL'
INSERT INTO public.llm_providers (id, name) VALUES (3, 'Google');
INSERT INTO public.llm_models (id, name, llm_provider_id, provider_model_id, is_temperature_supported)
  VALUES (14, 'Gemini 2.5 Flash', 3, 'gemini-2.5-flash', true), (16, 'GPT-5', 1, 'gpt-5', false),
    (19, 'Gemini 3.5 Flash', 3, 'gemini-3.5-flash', true);
UPDATE public.humor_flavor_steps SET llm_model_id = 14;
SELECT setval('public.caption_generation_models_id_seq', 15, true);
SQL
pass=0; fail=0
expect() { if [[ "$2" == $3 ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1 (got: $2)"; fi; }
pre=$(psql -At -F '|' -f "$m/preflight_033_readonly.sql")
expect "preflight flags the lagging sequence" "$pre" "*sequence*|will fix*"
expect "preflight finds no 3.8 row yet" "$pre" "*no gemini-3.8-flash row yet|0|0|ok*"
psql -f "$m/033_add_gemini_3_8_flash_model.sql" >/dev/null
psql -f "$m/033_add_gemini_3_8_flash_model.sql" >/dev/null
expect "applying twice adds exactly one row" "$(psql -At -c "SELECT count(*) FROM public.llm_models WHERE provider_model_id = 'gemini-3.8-flash'")" "1"
expect "the new row gets a fresh id after the highest existing one" "$(psql -At -c "SELECT id FROM public.llm_models WHERE provider_model_id = 'gemini-3.8-flash'")" "20"
expect "the new row uses the Google provider and copies temperature support" "$(psql -At -F '|' -c "SELECT p.name, m.is_temperature_supported FROM public.llm_models m JOIN public.llm_providers p ON p.id = m.llm_provider_id WHERE m.provider_model_id = 'gemini-3.8-flash'")" "Google|t"
expect "prompt steps are not changed" "$(psql -At -c "SELECT count(*) FROM public.humor_flavor_steps WHERE llm_model_id <> 14")" "0"
expect "verification reports the sequence as fixed" "$(psql -At -F '|' -f "$m/verify_033_readonly.sql" | tail -1)" "*|t"
psql -c "INSERT INTO public.llm_model_responses (processing_time_seconds, llm_model_id, caption_request_id, llm_system_prompt, llm_user_prompt, humor_flavor_id) VALUES (1, 20, 1, 's', 'u', 1)" >/dev/null
out=$(psql -f "$m/033_rollback.sql" 2>&1 || true)
expect "rollback refuses while generation history uses the row" "$out" "*referenced by generation history*"
expect "the referenced row and its history are kept" "$(psql -At -c "SELECT count(*) FROM public.llm_model_responses WHERE llm_model_id = 20")" "1"
psql -c "DELETE FROM public.llm_model_responses WHERE llm_model_id = 20" >/dev/null
psql -f "$m/033_rollback.sql" >/dev/null
expect "rollback removes an unused row" "$(psql -At -c "SELECT count(*) FROM public.llm_models WHERE provider_model_id = 'gemini-3.8-flash'")" "0"
echo "033 verification: $pass passed, $fail failed."
[ "$fail" = 0 ]
