-- READ-ONLY preflight for 030/031/032. Run in the Supabase SQL Editor BEFORE applying anything.
-- Confirms your live project still matches the restored schema the migrations were verified
-- against. Every row should say ok. Reads catalog metadata and the flavor mix only.
WITH pipeline(t) AS (VALUES ('llm_model_responses'), ('llm_prompt_chains'), ('caption_requests'),
    ('study_caption_mappings'), ('humor_flavors'), ('humor_flavor_steps'), ('humor_flavor_mix'),
    ('humor_flavor_step_types'), ('llm_models'), ('llm_providers'), ('llm_input_types'),
    ('llm_output_types'), ('terms'), ('caption_examples'), ('community_contexts')),
rls_on(t) AS (VALUES ('caption_generation_jobs'), ('caption_generation_tasks'),
    ('image_content_assets'), ('image_content_hashes'), ('images')),
fn(sig, md5, secdef) AS (VALUES
    ('public.submit_caption_generation_job(uuid,text,text,jsonb,jsonb)', '2e34cf09e0ad89959d9c6471624e8a74', false),
    ('public.caption_like_counter_tg()', '5b3dc1844cff8b8236822e7306645870', false),
    ('public.can_access_image(uuid)', 'ee2418b6555e68973d8a7723f10f3f71', true),
    ('public.sync_image_content_hashes()', 'e08316e2cb88e81768ac39a68e55ca0a', true)),
checks(name, expected, actual) AS (
  SELECT 'server version 15 or later', 'true', (current_setting('server_version_num')::int >= 150000)::text
  UNION ALL SELECT 'running as postgres (SQL Editor)', 'postgres', current_user::text
  UNION ALL SELECT 'RLS off today: ' || t, 'false', coalesce((SELECT relrowsecurity::text FROM pg_class WHERE oid = to_regclass('public.' || t)), 'missing') FROM pipeline
  UNION ALL SELECT 'RLS off today: captions', 'false', coalesce((SELECT relrowsecurity::text FROM pg_class WHERE oid = to_regclass('public.captions')), 'missing')
  UNION ALL SELECT 'RLS already on: ' || t, 'true', coalesce((SELECT relrowsecurity::text FROM pg_class WHERE oid = to_regclass('public.' || t)), 'missing') FROM rls_on
  UNION ALL SELECT 'no FORCE RLS on captions', 'false', (SELECT relforcerowsecurity::text FROM pg_class WHERE oid = 'public.captions'::regclass)
  UNION ALL SELECT 'captions owned by postgres', 'postgres', (SELECT pg_get_userbyid(relowner)::text FROM pg_class WHERE oid = 'public.captions'::regclass)
  UNION ALL SELECT 'anon can still write prompt logs (the exposure)', 'true', has_table_privilege('anon', 'public.llm_model_responses', 'INSERT')::text
  UNION ALL SELECT 'anon can still rewrite prompt templates (the exposure)', 'true', has_table_privilege('anon', 'public.humor_flavor_steps', 'UPDATE')::text
  UNION ALL SELECT 'the five original caption policies exist', '5', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = 'captions' AND policyname IN (
      'Anonymous users cannot publish captions to public', 'Authenticated users create captions for accessible images',
      'Own caption delete + admin delete all', 'Own caption update + admin update all', 'Users can view captions for accessible images'))
  UNION ALL SELECT 'no policies from 030/032 yet', '0', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public'
      AND policyname IN ('Pipeline configuration is readable', 'Visitors can view public captions on shared images'))
  UNION ALL SELECT 'function exists: ' || sig, 'true', (to_regprocedure(sig) IS NOT NULL)::text FROM fn
  UNION ALL SELECT 'body matches the restored dump: ' || sig, md5, coalesce((SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure(sig)), 'missing') FROM fn
  UNION ALL SELECT 'security definer as restored: ' || sig, secdef::text, coalesce((SELECT prosecdef::text FROM pg_proc WHERE oid = to_regprocedure(sig)), 'missing') FROM fn
  UNION ALL SELECT 'all 11 job and image-hash functions exist', '11', (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN (
      'submit_caption_generation_job', 'claim_caption_generation_task', 'checkpoint_caption_generation_task', 'fail_caption_generation_task',
      'dispatch_caption_generation_tasks', 'get_caption_generation_job', 'claim_image_content_upload', 'find_image_content_duplicate',
      'find_ready_image_content_asset', 'finish_image_content_upload', 'release_image_content_upload'))
  UNION ALL SELECT 'view v_richest_image_dedup exists', 'true', (to_regclass('public.v_richest_image_dedup') IS NOT NULL)::text
  UNION ALL SELECT 'default flavor mix is 69,99,101,102', '69,99,101,102', (SELECT string_agg(humor_flavor_id::text, ',' ORDER BY humor_flavor_id) FROM public.humor_flavor_mix)
  UNION ALL SELECT 'RLS off today: ' || t, 'false', coalesce((SELECT relrowsecurity::text FROM pg_class WHERE oid = to_regclass('public.' || t)), 'missing')
    FROM (VALUES ('caption_votes'), ('caption_saves'), ('reported_captions')) AS v(t)
  UNION ALL SELECT '032 precheck: every vote is +1 or -1', '0', (SELECT count(*)::text FROM public.caption_votes WHERE vote_value NOT IN (-1, 1))
  UNION ALL SELECT '032 precheck: no duplicate votes by one user on one caption', '0', (SELECT count(*)::text FROM (
      SELECT 1 FROM public.caption_votes GROUP BY profile_id, caption_id HAVING count(*) > 1) d)
  UNION ALL SELECT '032 precheck: the three original report policies exist', '3', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = 'reported_captions')
  UNION ALL SELECT '032 precheck: no vote or save policies yet', '0', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('caption_votes', 'caption_saves'))
  UNION ALL SELECT 'function exists: public.can_access_caption(uuid)', 'true', (to_regprocedure('public.can_access_caption(uuid)') IS NOT NULL)::text
  UNION ALL SELECT 'function exists: public.can_access_caption(text)', 'true', (to_regprocedure('public.can_access_caption(text)') IS NOT NULL)::text
  UNION ALL SELECT 'no Realtime publication streams caption, vote, save or prompt tables', '0', (SELECT count(*)::text FROM pg_publication_tables
      WHERE schemaname = 'public' AND tablename IN ('captions', 'caption_votes', 'caption_saves', 'reported_captions', 'llm_model_responses', 'images'))
  UNION ALL SELECT 'no caption job is queued or running', '0', (SELECT count(*)::text FROM public.caption_generation_tasks WHERE status IN ('queued', 'running'))
)
SELECT name AS check, expected, actual, CASE WHEN actual = expected THEN 'ok' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;
