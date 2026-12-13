-- READ-ONLY preflight for 037. Run in the Supabase SQL Editor. Every row should say ok.
WITH checks(name, expected, actual) AS (
  SELECT 'running as postgres (SQL Editor)', 'postgres', current_user::text
  UNION ALL SELECT '036 is applied: captions.posted_at exists', 'true',
    (EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'captions' AND column_name = 'posted_at'))::text
  UNION ALL SELECT '036 is applied: the Newest feed function exists', 'true',
    (to_regprocedure('public.get_posted_caption_feed(integer, timestamp with time zone, uuid)') IS NOT NULL)::text
  UNION ALL SELECT '032 is applied: RLS is on for captions and images', 'true|true',
    (SELECT string_agg(relrowsecurity::text, '|' ORDER BY relname) FROM pg_class
      WHERE oid IN ('public.captions'::regclass, 'public.images'::regclass))
  UNION ALL SELECT 'the function does not exist yet', 'false',
    (to_regprocedure('public.get_popular_captions(text, integer)') IS NOT NULL)::text
)
SELECT name AS check, expected, actual, CASE WHEN actual = expected THEN 'ok' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;
