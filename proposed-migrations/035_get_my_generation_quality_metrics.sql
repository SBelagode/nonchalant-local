-- PROPOSED MIGRATION. NOT APPLIED. Adds one read-only function; no tables, no data changes.
-- Independent of 034, which it leaves untouched.
--
-- public.get_my_generation_quality_metrics() returns the signed-in user's end-to-end generation
-- latency for Funnybone's /metrics page: the median, the 90th percentile and the number of jobs
-- they are based on. Same security model as 034: it runs as its owner because migration 030
-- keeps the job tables private, looks only at rows where user_id = auth.uid(), takes no
-- arguments, and returns three numbers. No job ids, timestamps, nudges, prompts or outputs.
--
-- Population: exactly 034's "jobs with captions" (local jobs, whose request has a
-- contextSnapshots object, where every task has finished and at least one completed).
-- Latency: from the job's created_at to the moment its last task finished, max(updated_at).
-- A finished task is never updated again, so this is when the job finished.
BEGIN;

CREATE OR REPLACE FUNCTION public.get_my_generation_quality_metrics()
RETURNS TABLE (
  latency_jobs integer,
  median_latency_seconds numeric,
  p90_latency_seconds numeric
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
    SELECT j.id, j.created_at
    FROM public.caption_generation_jobs j
    JOIN me ON me.uid IS NOT NULL AND j.user_id = me.uid
    WHERE jsonb_typeof(j.request -> 'contextSnapshots') = 'object'
  ),
  qualifying AS (
    SELECT greatest(0, extract(epoch FROM max(t.updated_at) - lj.created_at)) AS seconds
    FROM local_jobs lj
    JOIN public.caption_generation_tasks t ON t.job_id = lj.id
    GROUP BY lj.id, lj.created_at
    HAVING bool_and(t.status IN ('completed', 'failed')) AND bool_or(t.status = 'completed')
  )
  SELECT
    count(*)::integer,
    round((percentile_cont(0.5) WITHIN GROUP (ORDER BY seconds))::numeric, 1),
    round((percentile_cont(0.9) WITHIN GROUP (ORDER BY seconds))::numeric, 1)
  FROM qualifying
$$;

REVOKE ALL ON FUNCTION public.get_my_generation_quality_metrics() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_generation_quality_metrics() TO authenticated;

COMMIT;
