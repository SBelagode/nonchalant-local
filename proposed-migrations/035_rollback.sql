-- Rollback for 035. Removes only the function; no data is touched. 034 is unaffected.
DROP FUNCTION IF EXISTS public.get_my_generation_quality_metrics();
