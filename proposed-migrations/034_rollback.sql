-- ROLLBACK for 034. Removes the read-only metrics function. No tables or rows are affected.
BEGIN;
DROP FUNCTION IF EXISTS public.get_my_generation_metrics();
COMMIT;
