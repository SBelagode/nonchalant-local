-- READ-ONLY verification after 037. Run in the Supabase SQL Editor. Every row should say ok.
WITH fn AS (SELECT * FROM pg_proc WHERE oid = to_regprocedure('public.get_popular_captions(text, integer)')),
checks(name, expected, actual) AS (
  SELECT 'function exists', 'true', (EXISTS (SELECT 1 FROM fn))::text
  UNION ALL SELECT 'runs as its owner (SECURITY DEFINER)', 'true', (SELECT prosecdef::text FROM fn)
  UNION ALL SELECT 'fixed empty search_path', 'search_path=""', (SELECT array_to_string(proconfig, ',') FROM fn)
  UNION ALL SELECT 'read-only (STABLE)', 's', (SELECT provolatile::text FROM fn)
  UNION ALL SELECT 'owned by postgres', 'postgres', (SELECT pg_get_userbyid(proowner)::text FROM fn)
  UNION ALL SELECT 'returns only feed fields',
    'caption_id,content,like_count,ranked_at,image_id,image_url,is_common_use',
    (SELECT array_to_string(proargnames[3:], ',') FROM fn)
  UNION ALL SELECT 'signed-out visitors and signed-in users can call it', 'true|true',
    has_function_privilege('anon', 'public.get_popular_captions(text, integer)', 'EXECUTE')::text || '|'
      || has_function_privilege('authenticated', 'public.get_popular_captions(text, integer)', 'EXECUTE')::text
  UNION ALL SELECT 'PUBLIC cannot call it', 'false', (SELECT coalesce(bool_or(a.grantee = 0), false)::text
    FROM fn, aclexplode(fn.proacl) a WHERE a.privilege_type = 'EXECUTE')
  UNION ALL SELECT 'no imported public caption on a private image is returned', '0',
    (SELECT count(*)::text FROM public.get_popular_captions('all', 100) p
      JOIN public.captions c ON c.id = p.caption_id JOIN public.images i ON i.id = c.image_id
      WHERE c.posted_at IS NULL AND NOT coalesce(i.is_public, false))
  UNION ALL SELECT 'every row is posted, or a liked public caption on a public image', '0',
    (SELECT count(*)::text FROM public.get_popular_captions('all', 100) p
      JOIN public.captions c ON c.id = p.caption_id JOIN public.images i ON i.id = c.image_id
      WHERE NOT (c.is_public AND (c.posted_at IS NOT NULL OR (i.is_public AND c.like_count > 0))))
  UNION ALL SELECT 'image rows stay private (no images policy mentions posts)', '0',
    (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = 'images'
      AND (qual ILIKE '%posted_at%' OR qual ILIKE '%captions%'))
)
SELECT name AS check, expected, actual, CASE WHEN actual = expected THEN 'ok' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;
