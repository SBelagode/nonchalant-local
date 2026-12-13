-- Rollback for 037. Removes only this function; no data is touched. 036 is unaffected, and
-- Funnybone's popular views fall back to their previous query.
DROP FUNCTION IF EXISTS public.get_popular_captions(text, integer);
