-- READ-ONLY verification after applying migrations. Run in the Supabase SQL Editor.
-- Uses privilege functions and catalog reads only, so nothing is written. Rows for 031 and 032
-- say "not applied" if you skipped them. Every other row should say ok.
WITH pipeline(t) AS (VALUES ('llm_model_responses'), ('llm_prompt_chains'), ('caption_requests'),
    ('study_caption_mappings'), ('humor_flavors'), ('humor_flavor_steps'), ('humor_flavor_mix'),
    ('humor_flavor_step_types'), ('llm_models'), ('llm_providers'), ('llm_input_types'),
    ('llm_output_types'), ('terms'), ('caption_examples'), ('community_contexts')),
config(t) AS (SELECT t FROM pipeline WHERE t NOT IN ('llm_model_responses', 'llm_prompt_chains',
    'caption_requests', 'study_caption_mappings')),
private_rows(t) AS (VALUES ('llm_model_responses'), ('llm_prompt_chains'), ('caption_requests'),
    ('study_caption_mappings'), ('caption_generation_jobs'), ('caption_generation_tasks'),
    ('image_content_assets'), ('image_content_hashes'), ('v_richest_image_dedup')),
roles(r) AS (VALUES ('anon'), ('authenticated')),
writes(p) AS (VALUES ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')),
fns(sig) AS (VALUES ('public.submit_caption_generation_job(uuid,text,text,jsonb,jsonb)'),
    ('public.claim_caption_generation_task(uuid)'), ('public.checkpoint_caption_generation_task(uuid,uuid,text,text[])'),
    ('public.fail_caption_generation_task(uuid,uuid,text,boolean)'), ('public.dispatch_caption_generation_tasks(uuid)'),
    ('public.get_caption_generation_job(uuid,uuid,text)'), ('public.claim_image_content_upload(text,text)'),
    ('public.find_image_content_duplicate(text,text,uuid,text,boolean)'), ('public.find_ready_image_content_asset(text,text)'),
    ('public.finish_image_content_upload(uuid,uuid,text,text)'), ('public.release_image_content_upload(uuid,uuid)')),
applied AS (SELECT
    (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.captions'::regclass) AS m032,
    (SELECT prosrc LIKE '%pg_advisory_xact_lock%' FROM pg_proc
      WHERE oid = 'public.submit_caption_generation_job(uuid,text,text,jsonb,jsonb)'::regprocedure) AS m031),
checks(name, expected, actual) AS (
  -- 030: prompt logs and pipeline rows are private
  SELECT '030 RLS on: ' || t, 'true', (SELECT relrowsecurity::text FROM pg_class WHERE oid = to_regclass('public.' || t)) FROM pipeline
  UNION ALL SELECT '030 ' || r || ' cannot read ' || t, 'false', has_table_privilege(r, 'public.' || t, 'SELECT')::text FROM roles, private_rows
  -- 030: configuration is readable, never writable
  UNION ALL SELECT '030 ' || r || ' cannot ' || p || ' ' || t, 'false', has_table_privilege(r, 'public.' || t, p)::text FROM roles, writes, pipeline
  UNION ALL SELECT '030 ' || r || ' can read config ' || t, 'true', has_table_privilege(r, 'public.' || t, 'SELECT')::text FROM roles, config
  UNION ALL SELECT '030 read policy on ' || t, '1', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND policyname = 'Pipeline configuration is readable' AND cmd = 'SELECT') FROM config
  UNION ALL SELECT '030 no write policy for clients on ' || t, '0', (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = t AND cmd <> 'SELECT') FROM pipeline
  -- 030: job and image-hash functions are service-role only
  UNION ALL SELECT '030 ' || r || ' cannot execute ' || sig, 'false', has_function_privilege(r, sig, 'EXECUTE')::text FROM roles, fns
  UNION ALL SELECT '030 service_role can execute ' || sig, 'true', has_function_privilege('service_role', sig, 'EXECUTE')::text FROM fns
  UNION ALL SELECT '030 service_role can write prompt logs', 'true', has_table_privilege('service_role', 'public.llm_model_responses', 'INSERT')::text
  UNION ALL SELECT '030 service_role can edit prompt templates', 'true', has_table_privilege('service_role', 'public.humor_flavor_steps', 'UPDATE')::text
  -- Unchanged: Funnybone's own tables
  UNION ALL SELECT 'unchanged: authenticated can upload images', 'true', has_table_privilege('authenticated', 'public.images', 'INSERT')::text
  UNION ALL SELECT 'unchanged: authenticated can vote', 'true', has_any_column_privilege('authenticated', 'public.caption_votes', 'INSERT')::text
  UNION ALL SELECT 'unchanged: authenticated can save captions', 'true', has_any_column_privilege('authenticated', 'public.caption_saves', 'INSERT')::text
  UNION ALL SELECT 'unchanged: hash-sync trigger runs as its owner', 'true', (SELECT prosecdef::text FROM pg_proc WHERE oid = 'public.sync_image_content_hashes()'::regprocedure)
  -- 031 (optional)
  UNION ALL SELECT '031 one-active-job guard in submit function', 'true',
    CASE WHEN (SELECT m031 FROM applied) THEN 'true' ELSE 'not applied' END
  -- 032 (optional)
  UNION ALL SELECT '032 RLS on captions', 'true', CASE WHEN (SELECT m032 FROM applied) THEN 'true' ELSE 'not applied' END
  UNION ALL SELECT '032 anon cannot ' || p || ' captions', 'false',
    CASE WHEN (SELECT m032 FROM applied) THEN has_table_privilege('anon', 'public.captions', p)::text ELSE 'not applied' END FROM writes
  UNION ALL SELECT '032 six caption policies (five original + visitors)', '6',
    CASE WHEN (SELECT m032 FROM applied) THEN (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = 'captions') ELSE 'not applied' END
  UNION ALL SELECT '032 RLS on ' || t, 'true',
    CASE WHEN (SELECT m032 FROM applied) THEN (SELECT relrowsecurity::text FROM pg_class WHERE oid = to_regclass('public.' || t)) ELSE 'not applied' END
    FROM (VALUES ('caption_votes'), ('caption_saves'), ('reported_captions')) AS v(t)
  UNION ALL SELECT '032 anon has no ' || p || ' on ' || t, 'false',
    CASE WHEN (SELECT m032 FROM applied) THEN has_table_privilege('anon', 'public.' || t, p)::text ELSE 'not applied' END
    FROM (VALUES ('caption_votes'), ('caption_saves'), ('reported_captions')) AS v(t),
      (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS q(p)
  UNION ALL SELECT '032 signed-in users cannot insert captions directly', 'false',
    CASE WHEN (SELECT m032 FROM applied) THEN has_table_privilege('authenticated', 'public.captions', 'INSERT')::text ELSE 'not applied' END
  UNION ALL SELECT '032 owners cannot change caption ' || c, 'false',
    CASE WHEN (SELECT m032 FROM applied) THEN has_column_privilege('authenticated', 'public.captions', c, 'UPDATE')::text ELSE 'not applied' END
    FROM (VALUES ('like_count'), ('is_featured'), ('image_id'), ('content'), ('profile_id')) AS v(c)
  UNION ALL SELECT '032 owners can post or unpost (is_public)', 'true',
    CASE WHEN (SELECT m032 FROM applied) THEN has_column_privilege('authenticated', 'public.captions', 'is_public', 'UPDATE')::text ELSE 'not applied' END
  UNION ALL SELECT '032 votes cannot be edited in place', 'false',
    CASE WHEN (SELECT m032 FROM applied) THEN has_table_privilege('authenticated', 'public.caption_votes', 'UPDATE')::text ELSE 'not applied' END
  UNION ALL SELECT '032 vote rules: +1/-1 check and one vote per user per caption', '2',
    CASE WHEN (SELECT m032 FROM applied) THEN (SELECT count(*)::text FROM pg_constraint WHERE conrelid = 'public.caption_votes'::regclass
      AND conname IN ('caption_votes_vote_value_check', 'caption_votes_one_per_user_caption')) ELSE 'not applied' END
  UNION ALL SELECT '032 own-row policies on votes and saves', '6',
    CASE WHEN (SELECT m032 FROM applied) THEN (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename IN ('caption_votes', 'caption_saves')) ELSE 'not applied' END
  UNION ALL SELECT '032 helper functions have a fixed search_path', '3',
    CASE WHEN (SELECT m032 FROM applied) THEN (SELECT count(*)::text FROM pg_proc WHERE oid IN ('public.can_access_image(uuid)'::regprocedure,
      'public.can_access_caption(uuid)'::regprocedure, 'public.can_access_caption(text)'::regprocedure) AND proconfig IS NOT NULL) ELSE 'not applied' END
  UNION ALL SELECT '032 like counter runs as owner, fixed search_path', 'true|search_path=""',
    CASE WHEN (SELECT m032 FROM applied) THEN (SELECT prosecdef::text || '|' || coalesce(array_to_string(proconfig, ','), '') FROM pg_proc WHERE oid = 'public.caption_like_counter_tg()'::regprocedure) ELSE 'not applied' END
)
SELECT name AS check, expected, actual,
  CASE WHEN actual = expected THEN 'ok' WHEN actual = 'not applied' THEN 'not applied' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;
