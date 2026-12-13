-- READ-ONLY preflight for 035. Run in the Supabase SQL Editor. Every row should say ok.
WITH checks(name, expected, actual) AS (
  SELECT 'running as postgres (SQL Editor)', 'postgres', current_user::text
  UNION ALL SELECT 'caption_generation_jobs has user_id, request (jsonb), created_at', '3',
    (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'caption_generation_jobs'
      AND ((column_name = 'user_id' AND data_type = 'uuid') OR (column_name = 'request' AND data_type = 'jsonb')
        OR (column_name = 'created_at' AND data_type = 'timestamp with time zone')))
  UNION ALL SELECT 'caption_generation_tasks has job_id, status, updated_at (timestamptz)', '3',
    (SELECT count(*)::text FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'caption_generation_tasks'
      AND (column_name IN ('job_id', 'status')
        OR (column_name = 'updated_at' AND data_type = 'timestamp with time zone')))
  UNION ALL SELECT '030 is applied: signed-in users cannot read jobs directly', 'false',
    has_table_privilege('authenticated', 'public.caption_generation_jobs', 'SELECT')::text
  UNION ALL SELECT 'auth.uid() exists', 'true', (to_regprocedure('auth.uid()') IS NOT NULL)::text
  UNION ALL SELECT 'function does not exist yet', 'false',
    (to_regprocedure('public.get_my_generation_quality_metrics()') IS NOT NULL)::text
  UNION ALL SELECT 'no finished task was updated before its job was created', '0',
    (SELECT count(*)::text FROM public.caption_generation_tasks t
      JOIN public.caption_generation_jobs j ON j.id = t.job_id
      WHERE t.status IN ('completed', 'failed') AND t.updated_at < j.created_at)
)
SELECT name AS check, expected, actual, CASE WHEN actual = expected THEN 'ok' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;
