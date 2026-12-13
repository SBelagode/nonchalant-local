-- READ-ONLY. Records the access-control state of every object migrations 030, 031 and 032 touch:
-- RLS flags, constraints, policies, table and column privileges, and function security settings,
-- privileges and body
-- hashes. Run it before and after, and download the result as CSV (it contains no row data).
WITH t(name) AS (VALUES ('llm_model_responses'), ('llm_prompt_chains'), ('caption_requests'),
    ('study_caption_mappings'), ('humor_flavors'), ('humor_flavor_steps'), ('humor_flavor_mix'),
    ('humor_flavor_step_types'), ('llm_models'), ('llm_providers'), ('llm_input_types'),
    ('llm_output_types'), ('terms'), ('caption_examples'), ('community_contexts'),
    ('caption_generation_jobs'), ('caption_generation_tasks'), ('image_content_assets'),
    ('image_content_hashes'), ('v_richest_image_dedup'), ('captions'), ('images'), ('caption_votes'),
    ('caption_saves'), ('reported_captions')),
f(name) AS (VALUES ('submit_caption_generation_job'), ('claim_caption_generation_task'),
    ('checkpoint_caption_generation_task'), ('fail_caption_generation_task'),
    ('dispatch_caption_generation_tasks'), ('get_caption_generation_job'),
    ('claim_image_content_upload'), ('find_image_content_duplicate'),
    ('find_ready_image_content_asset'), ('finish_image_content_upload'),
    ('release_image_content_upload'), ('caption_like_counter_tg'), ('can_access_image'),
    ('can_access_caption'),
    ('sync_image_content_hashes'), ('is_superadmin')),
rel AS (SELECT c.* FROM pg_class c JOIN t ON t.name = c.relname
        WHERE c.relnamespace = 'public'::regnamespace),
fn AS (SELECT p.* FROM pg_proc p JOIN f ON f.name = p.proname
       WHERE p.pronamespace = 'public'::regnamespace)
SELECT 'rls' AS kind, relname::text AS object, relrowsecurity::text AS detail FROM rel
UNION ALL
SELECT 'owner', relname::text, pg_get_userbyid(relowner)::text FROM rel
UNION ALL
SELECT 'constraint', rel.relname || ' / ' || con.conname, pg_get_constraintdef(con.oid)
FROM rel JOIN pg_constraint con ON con.conrelid = rel.oid
UNION ALL
SELECT 'policy', tablename || ' / ' || policyname,
  cmd || ' | ' || roles::text || ' | ' || permissive || ' | ' || coalesce(qual, '') || ' | ' || coalesce(with_check, '')
FROM pg_policies WHERE schemaname = 'public' AND tablename IN (SELECT name FROM t)
UNION ALL
SELECT 'table_grant', rel.relname || ' / ' || coalesce(r.rolname, 'PUBLIC'),
  string_agg(a.privilege_type, ',' ORDER BY a.privilege_type)
FROM rel, aclexplode(coalesce(rel.relacl, acldefault('r', rel.relowner))) a
LEFT JOIN pg_roles r ON r.oid = a.grantee
GROUP BY rel.relname, r.rolname
UNION ALL
SELECT 'column_grant', rel.relname || '.' || att.attname || ' / ' || coalesce(r.rolname, 'PUBLIC'),
  string_agg(a.privilege_type, ',' ORDER BY a.privilege_type)
FROM rel JOIN pg_attribute att ON att.attrelid = rel.oid AND att.attacl IS NOT NULL,
  aclexplode(att.attacl) a
LEFT JOIN pg_roles r ON r.oid = a.grantee
GROUP BY rel.relname, att.attname, r.rolname
UNION ALL
SELECT 'function', fn.oid::regprocedure::text,
  'security_definer=' || fn.prosecdef || ' | config=' || coalesce(array_to_string(fn.proconfig, ','), '')
  || ' | owner=' || pg_get_userbyid(fn.proowner) || ' | body_md5=' || md5(fn.prosrc)
FROM fn
UNION ALL
SELECT 'function_grant', fn.oid::regprocedure::text || ' / ' || coalesce(r.rolname, 'PUBLIC'),
  string_agg(a.privilege_type, ',' ORDER BY a.privilege_type)
FROM fn, aclexplode(coalesce(fn.proacl, acldefault('f', fn.proowner))) a
LEFT JOIN pg_roles r ON r.oid = a.grantee
GROUP BY fn.oid, r.rolname
ORDER BY 1, 2;
