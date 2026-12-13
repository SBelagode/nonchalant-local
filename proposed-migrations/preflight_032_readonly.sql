-- READ-ONLY preflight for 032, for a project where 030 (and optionally 031) are already applied.
-- Run in the Supabase SQL Editor before 032. Every row should say ok.
WITH fn(sig, md5, secdef) AS (VALUES
    ('public.caption_like_counter_tg()', '5b3dc1844cff8b8236822e7306645870', false),
    ('public.can_access_image(uuid)', 'ee2418b6555e68973d8a7723f10f3f71', true)),
checks(name, expected, actual) AS (
  SELECT 'running as postgres (SQL Editor)', 'postgres', current_user::text
  UNION ALL SELECT '030 is applied (prompt logs have RLS)', 'true', (SELECT relrowsecurity::text FROM pg_class WHERE oid = 'public.llm_model_responses'::regclass)
  UNION ALL SELECT '030 is applied (anon cannot read prompt logs)', 'false', has_table_privilege('anon', 'public.llm_model_responses', 'SELECT')::text
  UNION ALL SELECT 'RLS off today: ' || t, 'false', coalesce((SELECT relrowsecurity::text FROM pg_class WHERE oid = to_regclass('public.' || t)), 'missing')
    FROM (VALUES ('captions'), ('caption_votes'), ('caption_saves'), ('reported_captions')) AS v(t)
  UNION ALL SELECT 'no FORCE RLS on captions', 'false', (SELECT relforcerowsecurity::text FROM pg_class WHERE oid = 'public.captions'::regclass)
  UNION ALL SELECT 'captions owned by postgres', 'postgres', (SELECT pg_get_userbyid(relowner)::text FROM pg_class WHERE oid = 'public.captions'::regclass)
  UNION ALL SELECT 'the five original caption policies exist', '5', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = 'captions')
  UNION ALL SELECT 'the three original report policies exist', '3', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = 'reported_captions')
  UNION ALL SELECT 'no vote or save policies yet', '0', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('caption_votes', 'caption_saves'))
  UNION ALL SELECT 'every vote is +1 or -1', '0', (SELECT count(*)::text FROM public.caption_votes WHERE vote_value NOT IN (-1, 1))
  UNION ALL SELECT 'no duplicate votes by one user on one caption', '0', (SELECT count(*)::text FROM (
      SELECT 1 FROM public.caption_votes GROUP BY profile_id, caption_id HAVING count(*) > 1) d)
  UNION ALL SELECT 'new vote constraint names are free', '0', (SELECT count(*)::text FROM pg_constraint
      WHERE conname IN ('caption_votes_vote_value_check', 'caption_votes_one_per_user_caption'))
  UNION ALL SELECT 'body matches the restored dump: ' || sig, md5, coalesce((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure(sig)), 'missing') FROM fn
  UNION ALL SELECT 'security definer as restored: ' || sig, secdef::text, coalesce((SELECT prosecdef::text FROM pg_proc WHERE oid = to_regprocedure(sig)), 'missing') FROM fn
  UNION ALL SELECT 'function exists: ' || sig, 'true', (to_regprocedure(sig) IS NOT NULL)::text
    FROM (VALUES ('public.can_access_caption(uuid)'), ('public.can_access_caption(text)')) AS v(sig)
  UNION ALL SELECT 'no Realtime publication streams caption, vote or save tables', '0', (SELECT count(*)::text FROM pg_publication_tables
      WHERE schemaname = 'public' AND tablename IN ('captions', 'caption_votes', 'caption_saves', 'reported_captions'))
)
SELECT name AS check, expected, actual, CASE WHEN actual = expected THEN 'ok' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;
