-- PROPOSED MIGRATION. NOT APPLIED. Adds one read-only function; no tables, no data changes.
--
-- public.get_my_generation_metrics() returns the signed-in user's own generation metrics for
-- Funnybone's /metrics page. Migration 030 keeps the job tables private, so the function runs as
-- its owner to read them, but it only ever looks at rows where user_id = auth.uid() and returns
-- nothing but counts, percentages and seven daily counts: no job ids, nudge text, prompts,
-- outputs or other users' data. It takes no arguments, so a caller cannot ask about anyone else.
--
-- Population ("jobs with captions"): local jobs only, meaning the request has a contextSnapshots
-- object (imported course jobs do not; mock generation never wrote jobs), where every task has
-- finished (completed or failed) and at least one task completed. Each job is counted once.
-- Days are UTC calendar days.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_my_generation_metrics()
RETURNS TABLE (
  jobs_with_captions integer,
  nudged_jobs integer,
  nudge_usage_percent numeric,
  images_generated integer,
  images_regenerated integer,
  images_regenerated_percent numeric,
  daily_jobs jsonb
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH me AS (
    SELECT auth.uid() AS uid
  ),
  local_jobs AS (
    SELECT j.id, j.created_at, j.request -> 'contextSnapshots' AS snapshots
    FROM public.caption_generation_jobs j
    JOIN me ON me.uid IS NOT NULL AND j.user_id = me.uid
    WHERE jsonb_typeof(j.request -> 'contextSnapshots') = 'object'
  ),
  qualifying AS (
    SELECT lj.id, lj.created_at, lj.snapshots
    FROM local_jobs lj
    JOIN public.caption_generation_tasks t ON t.job_id = lj.id
    GROUP BY lj.id, lj.created_at, lj.snapshots
    HAVING bool_and(t.status IN ('completed', 'failed')) AND bool_or(t.status = 'completed')
  ),
  nudged AS (
    SELECT q.id
    FROM qualifying q
    WHERE EXISTS (
      SELECT 1 FROM jsonb_each(q.snapshots) AS s(image_id, context)
      WHERE jsonb_typeof(s.context) = 'string' AND (s.context #>> '{}') ~ '[^[:space:]]'
    )
  ),
  images AS (
    SELECT t.image_id, count(DISTINCT t.job_id) AS jobs
    FROM qualifying q
    JOIN public.caption_generation_tasks t ON t.job_id = q.id
    GROUP BY t.image_id
  ),
  days AS (
    SELECT ((now() AT TIME ZONE 'UTC')::date - offset_days) AS day
    FROM generate_series(6, 0, -1) AS offset_days
  )
  SELECT
    (SELECT count(*) FROM qualifying)::integer,
    (SELECT count(*) FROM nudged)::integer,
    round(100.0 * (SELECT count(*) FROM nudged) / nullif((SELECT count(*) FROM qualifying), 0), 1),
    (SELECT count(*) FROM images)::integer,
    (SELECT count(*) FROM images WHERE jobs >= 2)::integer,
    round(100.0 * (SELECT count(*) FROM images WHERE jobs >= 2)
      / nullif((SELECT count(*) FROM images), 0), 1),
    (SELECT jsonb_agg(jsonb_build_object(
        'day', to_char(d.day, 'YYYY-MM-DD'),
        'jobs', (SELECT count(*) FROM qualifying q
                 WHERE (q.created_at AT TIME ZONE 'UTC')::date = d.day))
      ORDER BY d.day)
     FROM days d)
$$;

REVOKE ALL ON FUNCTION public.get_my_generation_metrics() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_generation_metrics() TO authenticated;

COMMIT;
