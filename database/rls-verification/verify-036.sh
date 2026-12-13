#!/usr/bin/env bash
# Verifies proposed migration 036 (posted captions, Newest feed, image delivery) on a throwaway
# local Postgres built from the restored schema, with 030-035 applied first. Supabase Storage is
# represented by a minimal storage.buckets/objects stand-in with RLS on. Private socket, no TCP.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
m="$(cd "$here/../../proposed-migrations" && pwd)"
dump="${1:?Pass the path to the supabase-teaching-data directory}"
pg_bin="${CAPTION_TEST_PG_BIN:-/opt/homebrew/opt/postgresql@17/bin}"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/nonchalant-036.XXXXXX")"
cleanup() { "$pg_bin/pg_ctl" -D "$tmp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf -- "$tmp"; }
trap cleanup EXIT
python3 "$here/build_fixture.py" "$dump" > "$tmp/fixture.sql"
"$pg_bin/initdb" -D "$tmp/data" -A trust --no-locale -U postgres >/dev/null
"$pg_bin/pg_ctl" -D "$tmp/data" -l "$tmp/postgres.log" -o "-F -k $tmp -c listen_addresses=''" -w start >/dev/null
psql() { PGOPTIONS="-c client_min_messages=warning" "$pg_bin/psql" -X -q -h "$tmp" -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -f "$here/prelude.sql" -f "$tmp/fixture.sql" -f "$here/seed.sql" >/dev/null
psql -f "$m/030_secure_caption_pipeline_access.sql" -f "$m/031_one_active_caption_job_per_image.sql" \
  -f "$m/032_enable_captions_rls.sql" -f "$m/034_get_my_generation_metrics.sql" \
  -f "$m/035_get_my_generation_quality_metrics.sql" >/dev/null

A=aaaaaaaa-0000-4000-8000-000000000001
B=bbbbbbbb-0000-4000-8000-000000000002
KA="content/$(printf 'a%.0s' {1..64})"   # A's private image
KB="content/$(printf 'b%.0s' {1..64})"   # B's private image
IA=a3a3a3a3-0000-4000-8000-000000000003
IB=b3b3b3b3-0000-4000-8000-000000000003
P1=10000000-0000-4000-8000-000000000001   # A's caption that A will post
L1=10000000-0000-4000-8000-000000000002   # imported legacy: public, never posted
U1=10000000-0000-4000-8000-000000000003   # A's private caption, never posted
psql >/dev/null <<SQL
-- Supabase Storage stand-in: the real storage.objects also has RLS on.
CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL DEFAULT false);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id text REFERENCES storage.buckets(id), name text NOT NULL, owner uuid);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO anon, authenticated;
GRANT SELECT ON storage.objects, storage.buckets TO anon, authenticated;
INSERT INTO storage.buckets (id, name, public) VALUES ('nonchalant-local-images', 'nonchalant-local-images', false);
INSERT INTO storage.objects (bucket_id, name) VALUES ('nonchalant-local-images', '$KA'),
  ('nonchalant-local-images', '$KB'),
  ('nonchalant-local-images', 'uploads/$A/11111111-0000-4000-8000-000000000001');
INSERT INTO public.images (id, url, profile_id, is_common_use, is_public, additional_context, image_description) VALUES
  ('$IA', 'http://127.0.0.1:4020/local-images/$KA', '$A', false, false, 'SECRET NUDGE A', 'SECRET DESCRIPTION A'),
  ('$IB', 'http://127.0.0.1:4020/local-images/$KB', '$B', false, false, 'SECRET NUDGE B', 'SECRET DESCRIPTION B');
INSERT INTO public.captions (id, image_id, profile_id, content, is_public, like_count) VALUES
  ('$P1', '$IA', '$A', 'A caption A will post', false, 0),
  ('$L1', '$IA', '$A', 'Legacy public caption on a private image', true, 0),
  ('$U1', '$IA', '$A', 'A caption A keeps private', false, 0);
SQL
pre=$(psql -At -F '|' -f "$m/preflight_036_readonly.sql")
rows_before=$(psql -At -c "SELECT (SELECT count(*) FROM public.captions) || '/' || (SELECT count(*) FROM public.images) || '/' || (SELECT count(*) FROM public.caption_generation_jobs)")
psql -f "$m/036_posted_captions_feed.sql" >/dev/null

# as ROLE UID [extra claims json] -- SQL ; prints the last line (or the error)
as() {
  local role=$1 uid=$2 extra=${3:-} sql=$4 claims
  claims="{\"sub\":\"$uid\",\"role\":\"$role\"${extra}}"
  psql -At -F '|' -c "SET request.jwt.claim.sub = '$uid'; SET request.jwt.claims = '$claims'; SET ROLE $role; $sql" 2>&1 | grep -v '^CONTEXT:' | tail -1
}
anon() { psql -At -F '|' -c "SET ROLE anon; $1" 2>&1 | tail -1; }
pass=0; fail=0
expect() { if [[ "$2" == $3 ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; echo "     got: $2"; fi; }
same() { if [[ "$2" == "$3" ]]; then pass=$((pass+1)); echo "ok   $1"; else fail=$((fail+1)); echo "FAIL $1"; echo "     got: $2"; echo "    want: $3"; fi; }
feed_ids() { "$@" "SELECT coalesce(string_agg(caption_id::text, ',' ORDER BY posted_at DESC, caption_id DESC), '') FROM public.get_posted_caption_feed(50)"; }

expect "preflight passes before 036" "$(grep -c MISMATCH <<<"$pre" || true)" "0"
same "no caption is posted right after the migration (no backfill)" "$(psql -At -c "SELECT count(*) FROM public.captions WHERE posted_at IS NOT NULL")" "0"
same "the Newest feed starts empty for visitors" "$(feed_ids anon)" ""
same "a legacy public caption on a private image stays hidden from other users" \
  "$(as authenticated $B '' "SELECT count(*) FROM public.captions WHERE id = '$L1'")" "0"
same "and from signed-out visitors" "$(anon "SELECT count(*) FROM public.captions WHERE id = '$L1'")" "0"

# Posting
same "signed-out visitors cannot post" "$(anon "SELECT * FROM public.set_caption_posted('$P1', true)" | grep -o 'permission denied' || true)" "permission denied"
expect "an anonymous (guest) account cannot post" \
  "$(as authenticated $A ',"is_anonymous":true' "SELECT * FROM public.set_caption_posted('$P1', true)")" "*sign_in_required*"
expect "another user cannot post someone else's caption" \
  "$(as authenticated $B '' "SELECT * FROM public.set_caption_posted('$P1', true)")" "*caption_not_found*"
expect "a missing caption gets the same answer" \
  "$(as authenticated $A '' "SELECT * FROM public.set_caption_posted('99999999-0000-4000-8000-000000000009', true)")" "*caption_not_found*"
expect "nobody can set posted_at directly" \
  "$(as authenticated $A '' "UPDATE public.captions SET posted_at = now() WHERE id = '$P1'")" "*permission denied*"
same "the image stays hidden before posting" "$(anon "SELECT count(*) FROM storage.objects WHERE name = '$KA'")" "0"
same "the owner can read their own image" "$(as authenticated $A '' "SELECT count(*) FROM storage.objects WHERE name = '$KA'")" "1"
posted=$(as authenticated $A '' "SELECT is_public, posted_at IS NOT NULL FROM public.set_caption_posted('$P1', true)")
same "the author posts: public with a posting time" "$posted" "t|t"
first_time=$(psql -At -c "SELECT posted_at FROM public.captions WHERE id = '$P1'")
as authenticated $A '' "SELECT 1 FROM public.set_caption_posted('$P1', true)" >/dev/null
same "posting again keeps the original posting time" "$(psql -At -c "SELECT posted_at FROM public.captions WHERE id = '$P1'")" "$first_time"

# Visibility after posting
same "the new zero-vote post is in Newest for visitors, and nothing else is" "$(feed_ids anon)" "$P1"
same "and for other signed-in users" "$(feed_ids as authenticated $B '')" "$P1"
same "the feed row has only feed fields (likes 0, image URL, not shared)" \
  "$(anon "SELECT content, like_count, image_id, image_url, is_common_use FROM public.get_posted_caption_feed(50)")" \
  "A caption A will post|0|$IA|http://127.0.0.1:4020/local-images/$KA|f"
same "a share link resolves the posted caption for visitors" "$(anon "SELECT count(*) FROM public.get_posted_caption('$P1')")" "1"
same "but never a legacy or private one" \
  "$(anon "SELECT count(*) FROM public.get_posted_caption('$L1')")|$(anon "SELECT count(*) FROM public.get_posted_caption('$U1')")" "0|0"
same "other users can read the posted caption itself" "$(as authenticated $B '' "SELECT content FROM public.captions WHERE id = '$P1'")" "A caption A will post"
same "still not the author's private or legacy captions" \
  "$(as authenticated $B '' "SELECT count(*) FROM public.captions WHERE id IN ('$U1', '$L1')")" "0"
same "the image row stays private: no nudge or description for visitors" \
  "$(anon "SELECT count(*) FROM public.images WHERE id = '$IA'")|$(as authenticated $B '' "SELECT count(*) FROM public.images WHERE id = '$IA'")" "0|0"
same "embedding the image through the caption gives other users nothing" \
  "$(as authenticated $B '' "SELECT count(i.*) FROM public.captions c LEFT JOIN public.images i ON i.id = c.image_id WHERE c.id = '$P1'")" "0"
expect "the job tables stay closed" "$(as authenticated $B '' "SELECT count(*) FROM public.caption_generation_jobs")" "*permission denied*"
expect "model prompts and responses stay closed" "$(anon "SELECT count(*) FROM public.llm_model_responses")" "*permission denied*"

# Image bytes
same "visitors can now read exactly that image object" "$(anon "SELECT count(*) FROM storage.objects WHERE name = '$KA'")" "1"
same "but not another user's unposted image, nor temporary uploads" \
  "$(anon "SELECT count(*) FROM storage.objects WHERE name = '$KB'")|$(anon "SELECT count(*) FROM storage.objects WHERE name LIKE 'uploads/%'")" "0|0"
same "listing the bucket shows visitors only the posted image" "$(anon "SELECT count(*) FROM storage.objects")" "1"
same "B still sees only their own image and the posted one" "$(as authenticated $B '' "SELECT count(*) FROM storage.objects")" "2"
same "the image check rejects malformed names" \
  "$(anon "SELECT public.can_read_local_image_object('content/../x')")|$(anon "SELECT public.can_read_local_image_object(NULL)")" "f|f"

# Voting and saving
same "another user can vote on the post" \
  "$(as authenticated $B '' "INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES ('$P1', '$B', 1) RETURNING vote_value")" "1"
same "the vote counts" "$(psql -At -c "SELECT like_count FROM public.captions WHERE id = '$P1'")" "1"
same "another user can save the post" \
  "$(as authenticated $B '' "INSERT INTO public.caption_saves (caption_id, profile_id) VALUES ('$P1', '$B') RETURNING 1")" "1"
expect "but cannot vote on a legacy public caption" \
  "$(as authenticated $B '' "INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES ('$L1', '$B', 1)")" "*row-level security*"
expect "or save it" \
  "$(as authenticated $B '' "INSERT INTO public.caption_saves (caption_id, profile_id) VALUES ('$L1', '$B')")" "*row-level security*"
same "the popular feed still ranks by engagement and needs a public image" \
  "$(anon "SELECT count(*) FROM public.captions c JOIN public.images i ON i.id = c.image_id WHERE c.is_public AND i.is_public AND c.like_count > 0 AND c.id = '$P1'")" "0"

# Pagination: equal posting times are ordered by id, and pages never overlap or skip.
psql >/dev/null <<SQL
INSERT INTO public.captions (id, image_id, profile_id, content, is_public, like_count, posted_at) VALUES
  ('20000000-0000-4000-8000-000000000001', '$IA', '$A', 'p1', true, 0, '2026-11-30 10:00:00+00'),
  ('20000000-0000-4000-8000-000000000002', '$IA', '$A', 'p2', true, 0, '2026-11-30 10:00:00+00'),
  ('20000000-0000-4000-8000-000000000003', '$IA', '$A', 'p3', true, 0, '2026-11-30 09:00:00+00'),
  ('20000000-0000-4000-8000-000000000004', '$IA', '$A', 'p4', true, 0, '2026-11-30 08:00:00+00');
SQL
all=$(feed_ids anon)
pages=""
cursor="NULL, NULL"
for _ in 1 2 3 4; do
  page=$(anon "SELECT coalesce(string_agg(caption_id::text || '@' || posted_at::text, ',' ORDER BY posted_at DESC, caption_id DESC), '') FROM public.get_posted_caption_feed(2, $cursor)")
  [ -z "$page" ] && break
  pages="${pages:+$pages,}$(sed -E 's/@[^,]*//g' <<<"$page")"
  last="${page##*,}"
  cursor="'${last#*@}'::timestamptz, '${last%@*}'::uuid"
done
same "pages of 2 cover the whole feed exactly once, in order" "$pages" "$all"
same "ties on posting time are broken by id, newest first" \
  "$(anon "SELECT string_agg(content, ',' ORDER BY posted_at DESC, caption_id DESC) FROM public.get_posted_caption_feed(50) WHERE content LIKE 'p_'")" "p2,p1,p3,p4"
same "the page size is capped at 50 and at least 1" \
  "$(anon "SELECT count(*) FROM public.get_posted_caption_feed(0)")" "1"

# Unposting
same "the author can unpost" "$(as authenticated $A '' "SELECT is_public::text || '|' || coalesce(posted_at::text, 'null') FROM public.set_caption_posted('$P1', false)")" "false|null"
same "an unposted caption leaves Newest and is hidden again" \
  "$(anon "SELECT count(*) FROM public.get_posted_caption('$P1')")|$(as authenticated $B '' "SELECT count(*) FROM public.captions WHERE id = '$P1'")" "0|0"
psql -c "DELETE FROM public.captions WHERE id::text LIKE '20000000-%'" >/dev/null
same "with nothing posted, visitors cannot read the image again" "$(anon "SELECT count(*) FROM storage.objects WHERE name = '$KA'")" "0"

ver=$(psql -At -F '|' -f "$m/verify_036_readonly.sql")
expect "read-only verification passes" "$(grep -c MISMATCH <<<"$ver" || true)|$(grep -c '|ok$' <<<"$ver")" "0|13"
psql -f "$m/036_rollback.sql" >/dev/null
same "rollback removes the column, policies and functions" \
  "$(psql -At -c "SELECT (SELECT count(*) FROM information_schema.columns WHERE table_name = 'captions' AND column_name = 'posted_at') || '|' || (SELECT count(*) FROM pg_policies WHERE policyname IN ('Posted captions are visible to everyone', 'Local images: owners, shared images and posted captions')) || '|' || (SELECT count(*) FROM pg_proc WHERE proname IN ('set_caption_posted', 'get_posted_caption_feed', 'get_posted_caption', 'can_read_local_image_object'))")" "0|0|0"
same "rollback keeps every caption, image and job" \
  "$(psql -At -c "SELECT (SELECT count(*) FROM public.captions) || '/' || (SELECT count(*) FROM public.images) || '/' || (SELECT count(*) FROM public.caption_generation_jobs)")" "$rows_before"
same "after rollback the 032 rules apply again" "$(as authenticated $B '' "SELECT count(*) FROM public.captions WHERE id = '$L1'")" "0"
echo "036 verification: $pass passed, $fail failed."
[ "$fail" = 0 ]
