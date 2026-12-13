-- READ-ONLY verification after 034. Run in the Supabase SQL Editor. Every row should say ok.
WITH fn AS (SELECT * FROM pg_proc WHERE oid = to_regprocedure('public.get_my_generation_metrics()')),
checks(name, expected, actual) AS (
  SELECT 'function exists', 'true', (EXISTS (SELECT 1 FROM fn))::text
  UNION ALL SELECT 'runs as its owner (SECURITY DEFINER)', 'true', (SELECT prosecdef::text FROM fn)
  UNION ALL SELECT 'fixed empty search_path', 'search_path=""', (SELECT array_to_string(proconfig, ',') FROM fn)
  UNION ALL SELECT 'read-only (STABLE)', 's', (SELECT provolatile::text FROM fn)
  UNION ALL SELECT 'takes no arguments', '0', (SELECT pronargs::text FROM fn)
  UNION ALL SELECT 'owned by postgres', 'postgres', (SELECT pg_get_userbyid(proowner)::text FROM fn)
  UNION ALL SELECT 'returns only counts, percentages and daily counts',
    'jobs_with_captions,nudged_jobs,nudge_usage_percent,images_generated,images_regenerated,images_regenerated_percent,daily_jobs',
    (SELECT array_to_string(proargnames[1:], ',') FROM fn)
  UNION ALL SELECT 'signed-in users can call it', 'true',
    has_function_privilege('authenticated', 'public.get_my_generation_metrics()', 'EXECUTE')::text
  UNION ALL SELECT 'signed-out visitors cannot call it', 'false',
    has_function_privilege('anon', 'public.get_my_generation_metrics()', 'EXECUTE')::text
  UNION ALL SELECT 'PUBLIC cannot call it', 'false', (SELECT coalesce(bool_or(a.grantee = 0), false)::text
    FROM fn, aclexplode(fn.proacl) a WHERE a.privilege_type = 'EXECUTE')
  UNION ALL SELECT '030 still applies: signed-in users cannot read jobs directly', 'false',
    has_table_privilege('authenticated', 'public.caption_generation_jobs', 'SELECT')::text
  UNION ALL SELECT 'with no signed-in user it returns zero jobs', '0',
    (SELECT jobs_with_captions::text FROM public.get_my_generation_metrics())
  UNION ALL SELECT 'it always returns seven UTC days', '7',
    (SELECT jsonb_array_length(daily_jobs)::text FROM public.get_my_generation_metrics())
)
SELECT name AS check, expected, actual, CASE WHEN actual = expected THEN 'ok' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;

-- Optional, still read-only: see your own numbers as the app will. Replace the UUID with your
-- user id (Authentication -> Users), run the four lines together; ROLLBACK undoes the role change.
-- BEGIN;
-- SELECT set_config('request.jwt.claims', json_build_object('sub', '00000000-0000-0000-0000-000000000000', 'role', 'authenticated')::text, true);
-- SET LOCAL ROLE authenticated;
-- SELECT * FROM public.get_my_generation_metrics();
-- ROLLBACK;
