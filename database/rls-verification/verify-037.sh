#!/usr/bin/env bash
# Verifies proposed migration 037 (popular views include posted captions) on a throwaway local
# Postgres built from the restored schema, with 030-036 applied first. Supabase Storage is a
# minimal stand-in (036 adds a policy to it). Private socket, no TCP.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
m="$(cd "$here/../../proposed-migrations" && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-037.XXXXXX")"
cleanup() { "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$tmp"; }
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" -o "-F -k $tmp -c listen_addresses=''" -w start >/dev/null
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" -f "$here/seed.sql" >/dev/null
psql >/dev/null <<'SQL'
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id), name text NOT NULL, owner uuid);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT SELECT ON storage.objects, storage.buckets TO anon, authenticated;
INSERT INTO storage.buckets (id, name, public) VALUES ('nonchalant-local-images', 'nonchalant-local-images', false);
SQL
psql -f "$m/030_secure_caption_pipeline_access.sql" -f "$m/031_one_active_caption_job_per_image.sql" \
  -f "$m/032_enable_captions_rls.sql" -f "$m/034_get_my_generation_metrics.sql" \
  -f "$m/035_get_my_generation_quality_metrics.sql" -f "$m/036_posted_captions_feed.sql" >/dev/null

A=aaaaaaaa-0000-4000-8000-000000000001
B=bbbbbbbb-0000-4000-8000-000000000002
PRIV=a3a3a3a3-0000-4000-8000-000000000003   # A's private image
PUB=c1c1c1c1-0000-4000-8000-000000000003    # seed: a shared, public image
c() { printf '30000000-0000-4000-8000-%012d' "$1"; }
psql >/dev/null <<SQL
INSERT INTO public.images (id, url, profile_id, is_common_use, is_public, additional_context, image_description)
  VALUES ('$PRIV', 'http://127.0.0.1:4020/local-images/content/$(printf 'a%.0s' {1..64})', '$A', false, false,
          'SECRET NUDGE', 'SECRET DESCRIPTION');
-- The seed's public caption on the shared image would otherwise join in; keep it out of the way.
UPDATE public.captions SET is_public = false WHERE id = 'c2c2c2c2-0000-4000-8000-000000000003';
INSERT INTO public.captions (id, image_id, profile_id, content, is_public, like_count, created_datetime_utc, posted_at) VALUES
  -- Posted on A's private image
  ('$(c 1)', '$PRIV', '$A', 'posted zero likes',  true,   0, now() - interval '1 hour',   now() - interval '1 hour'),
  ('$(c 2)', '$PRIV', '$A', 'posted one like',    true,   0, now() - interval '2 days',   now() - interval '1 day'),
  ('$(c 3)', '$PRIV', '$A', 'posted very liked',  true, 100, now() - interval '400 days', now() - interval '2 days'),
  ('$(c 4)', '$PRIV', '$A', 'posted 40 days ago', true,   2, now() - interval '41 days',  now() - interval '40 days'),
  ('$(c 5)', '$PRIV', '$A', 'posted 2 years ago', true,   7, now() - interval '800 days', now() - interval '730 days'),
  -- Historical captions on the public image, never posted
  ('$(c 6)', '$PUB',  '$B', 'historical liked',      true,  5, now() - interval '3 days',  NULL),
  ('$(c 7)', '$PUB',  '$B', 'historical no likes',   true,  0, now() - interval '3 days',  NULL),
  ('$(c 8)', '$PUB',  '$B', 'historical 40 days',    true,  3, now() - interval '40 days', NULL),
  ('$(c 9)', '$PUB',  '$B', 'historical tie later',  true,  5, now() - interval '1 day',   NULL),
  -- Must never appear
  ('$(c 10)', '$PRIV', '$A', 'legacy private-image public', true, 50, now() - interval '1 day', NULL),
  ('$(c 11)', '$PRIV', '$A', 'unposted private',            false, 9, now() - interval '1 day', NULL),
  ('$(c 12)', '$PUB',  '$B', 'unposted on public image',    false, 9, now() - interval '1 day', NULL);
SQL
pre=$(psql -At -F '|' -f "$m/preflight_037_readonly.sql")
newest_before=$(psql -At -c "SELECT md5(pg_get_functiondef('public.get_posted_caption_feed(integer, timestamp with time zone, uuid)'::regprocedure))")
rows_before=$(psql -At -c "SELECT (SELECT count(*) FROM public.captions) || '/' || (SELECT count(*) FROM public.images)")
psql -f "$m/037_popular_captions_include_posts.sql" >/dev/null

as() { # ROLE UID SQL
  psql -At -F '|' -c "SET request.jwt.claim.sub = '$2'; SET request.jwt.claims = '{\"sub\":\"$2\",\"role\":\"$1\"}'; SET ROLE $1; $3" 2>&1 | grep -v '^CONTEXT:' | tail -1
}
anon() { psql -At -F '|' -c "SET ROLE anon; $1" 2>&1 | grep -v '^CONTEXT:' | tail -1; }
list() { echo "SELECT coalesce(string_agg(content, ',' ORDER BY ord), '') FROM public.get_popular_captions('$1', 100) WITH ORDINALITY AS t(caption_id, content, like_count, ranked_at, image_id, image_url, is_common_use, ord)"; }
pass=0; fail=0
expect() { if [[ "$2" == $3 ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; echo "     got: $2"; fi; }
same() { if [[ "$2" == "$3" ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; echo "     got: $2"; echo "    want: $3"; fi; }

expect "preflight passes before 037" "$(grep -c MISMATCH <<<"$pre" || true)" "0"

# B votes on the "one like" post through the normal path (036 makes it votable).
same "another user can vote on a posted caption" \
  "$(as authenticated $B "INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES ('$(c 2)', '$B', 1) RETURNING vote_value")" "1"
same "and save it" \
  "$(as authenticated $B "INSERT INTO public.caption_saves (caption_id, profile_id) VALUES ('$(c 2)', '$B') RETURNING 1")" "1"

week="posted very liked,historical tie later,historical liked,posted one like,posted zero likes"
same "Past Week: posts with 0, 1 and 100 likes plus liked history, ranked by likes" "$(anon "$(list week)")" "$week"
same "Past Month adds nothing older than 30 days" "$(anon "$(list past30)")" "$week"
same "Past Year adds the 40-day-old post and history" "$(anon "$(list year)")" \
  "posted very liked,historical tie later,historical liked,historical 40 days,posted 40 days ago,posted one like,posted zero likes"
same "All Time adds the two-year-old post" "$(anon "$(list all)")" \
  "posted very liked,posted 2 years ago,historical tie later,historical liked,historical 40 days,posted 40 days ago,posted one like,posted zero likes"
same "a post generated 400 days ago but posted 2 days ago counts as this week (posted_at window)" \
  "$(anon "SELECT count(*) FROM public.get_popular_captions('week', 100) WHERE content = 'posted very liked'")" "1"
same "equal likes: the more recent caption first (existing tie-break), then id" \
  "$(anon "SELECT string_agg(content, ',' ORDER BY ord) FROM public.get_popular_captions('week', 100) WITH ORDINALITY AS t(a, content, b, c, d, e, f, ord) WHERE b = 5")" \
  "historical tie later,historical liked"
same "signed-in users see exactly the same list" "$(as authenticated $B "$(list all)")" "$(anon "$(list all)")"
same "and so does the author" "$(as authenticated $A "$(list all)")" "$(anon "$(list all)")"
same "never the imported public caption on a private image, nor unposted ones" \
  "$(anon "SELECT count(*) FROM public.get_popular_captions('all', 100) WHERE content IN ('legacy private-image public', 'unposted private', 'unposted on public image', 'historical no likes')")" "0"
same "only feed fields come back" \
  "$(psql -At -c "SELECT string_agg(format_type(t, NULL), ',' ORDER BY ord) FROM pg_proc, unnest(proallargtypes) WITH ORDINALITY u(t, ord) WHERE oid = 'public.get_popular_captions(text, integer)'::regprocedure")" \
  "text,integer,uuid,text,bigint,timestamp with time zone,uuid,text,boolean"
same "the private image row is still unreadable (no nudge or description)" \
  "$(anon "SELECT count(*) FROM public.images WHERE id = '$PRIV'")|$(as authenticated $B "SELECT count(*) FROM public.images WHERE id = '$PRIV'")" "0|0"
same "the legacy caption itself is still unreadable to others" \
  "$(as authenticated $B "SELECT count(*) FROM public.captions WHERE id = '$(c 10)'")" "0"
same "the posted image's bytes are readable, as with 036" \
  "$(anon "SELECT public.can_read_local_image_object('content/$(printf 'a%.0s' {1..64})')")" "t"
expect "an unknown period is refused" "$(anon "SELECT * FROM public.get_popular_captions('today', 10)")" "*invalid_period*"
same "the limit is capped at 100 and at least 1" \
  "$(anon "SELECT count(*) FROM public.get_popular_captions('all', 0)")" "1"
expect "PUBLIC (no role grant) cannot call it" \
  "$(psql -At -c "CREATE ROLE nobody_037; SET ROLE nobody_037; SELECT * FROM public.get_popular_captions('all', 10);" 2>&1 | tail -1)" "*permission denied*"

# Unposting removes a post from the popular views too.
as authenticated $A "SELECT 1 FROM public.set_caption_posted('$(c 3)', false)" >/dev/null
same "an unposted caption leaves the popular views" \
  "$(anon "SELECT count(*) FROM public.get_popular_captions('all', 100) WHERE content = 'posted very liked'")" "0"

same "Newest (036) is untouched" \
  "$(psql -At -c "SELECT md5(pg_get_functiondef('public.get_posted_caption_feed(integer, timestamp with time zone, uuid)'::regprocedure))")" "$newest_before"
ver=$(psql -At -F '|' -f "$m/verify_037_readonly.sql")
expect "read-only verification passes" "$(grep -c MISMATCH <<<"$ver" || true)|$(grep -c '|ok$' <<<"$ver")" "0|11"
psql -f "$m/037_rollback.sql" >/dev/null
same "rollback removes only this function" \
  "$(psql -At -c "SELECT (to_regprocedure('public.get_popular_captions(text, integer)') IS NULL)::text || '/' || (to_regprocedure('public.get_posted_caption_feed(integer, timestamp with time zone, uuid)') IS NOT NULL)::text")" "true/true"
same "rollback keeps every caption and image" \
  "$(psql -At -c "SELECT (SELECT count(*) FROM public.captions) || '/' || (SELECT count(*) FROM public.images)")" "$rows_before"
echo "037 verification: $pass passed, $fail failed."
[ "$fail" = 0 ]
