#!/usr/bin/env bash
# Runs preflight_readonly.sql and verify_after_readonly.sql against a throwaway local copy of the
# restored schema, to prove they parse and report correctly. Nothing remote is contacted.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
m="$(cd "$here/../../proposed-migrations" && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-sqlfiles.XXXXXX")"
cleanup() { "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$tmp"; }
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" -o "-F -k $tmp -c listen_addresses=''" -w start >/dev/null
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" -f "$here/seed.sql" >/dev/null
# Stand-in for the view, with the dump's grants (the fixture does not rebuild its dependencies).
psql -c "CREATE VIEW public.v_richest_image_dedup AS SELECT id FROM public.images; GRANT ALL ON public.v_richest_image_dedup TO anon, authenticated, service_role;"
echo "== preflight (before)"; psql -P pager=off -At -F ' | ' -f "$m/preflight_readonly.sql" | grep -v '| ok$' || echo "(all ok)"
psql -f "$m/030_secure_caption_pipeline_access.sql" >/dev/null
echo "== verify (after 030 only)"; psql -P pager=off -At -F ' | ' -f "$m/verify_after_readonly.sql" | grep -v '| ok$' || echo "(all ok)"
psql -f "$m/031_one_active_caption_job_per_image.sql" >/dev/null
echo "== 032 preflight (after 030 and 031)"; psql -P pager=off -At -F ' | ' -f "$m/preflight_032_readonly.sql" | grep -v '| ok$' || echo "(all ok)"
psql -f "$m/032_enable_captions_rls.sql" >/dev/null
echo "== verify (after 030, 031, 032)"; psql -P pager=off -At -F ' | ' -f "$m/verify_after_readonly.sql" | grep -v '| ok$' || echo "(all ok)"
echo "checks in verify file: $(psql -At -f "$m/verify_after_readonly.sql" | wc -l | tr -d ' ')"
