-- READ-ONLY verification after 036. Run in the Supabase SQL Editor. Every row should say ok.
WITH fns AS (
  SELECT p.proname, p.prosecdef, array_to_string(p.proconfig, ',') AS config, pg_get_userbyid(p.proowner) AS owner,
    has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
    has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_exec,
    coalesce((SELECT bool_or(a.grantee = 0) FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE'), false) AS public_exec
  FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('set_caption_posted', 'get_posted_caption_feed', 'get_posted_caption', 'can_read_local_image_object')
),
checks(name, expected, actual) AS (
  SELECT 'captions.posted_at exists, nullable, no default', 'YES|',
    (SELECT is_nullable || '|' || coalesce(column_default, '') FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'captions' AND column_name = 'posted_at')
  UNION ALL SELECT 'signed-in users cannot set posted_at directly', 'false',
    has_column_privilege('authenticated', 'public.captions', 'posted_at', 'UPDATE')::text
  UNION ALL SELECT 'four functions, all SECURITY DEFINER with an empty search_path, owned by postgres', '4',
    (SELECT count(*)::text FROM fns WHERE prosecdef AND config = 'search_path=""' AND owner = 'postgres')
  UNION ALL SELECT 'only signed-in users can post', 'false|true',
    (SELECT anon_exec::text || '|' || auth_exec::text FROM fns WHERE proname = 'set_caption_posted')
  UNION ALL SELECT 'everyone can read the feed, one caption and the image check', '3',
    (SELECT count(*)::text FROM fns WHERE proname <> 'set_caption_posted' AND anon_exec AND auth_exec)
  UNION ALL SELECT 'PUBLIC has EXECUTE on none of them', '0',
    (SELECT count(*)::text FROM fns WHERE public_exec)
  UNION ALL SELECT 'the feed returns only feed fields',
    'caption_id,content,like_count,posted_at,image_id,image_url,is_common_use',
    (SELECT array_to_string(proargnames[4:], ',') FROM pg_proc WHERE oid =
      'public.get_posted_caption_feed(integer, timestamp with time zone, uuid)'::regprocedure)
  UNION ALL SELECT 'posted captions policy exists', '1',
    (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = 'captions'
      AND policyname = 'Posted captions are visible to everyone')
  UNION ALL SELECT 'storage policy exists for the local images bucket only (SELECT)', 'SELECT',
    (SELECT string_agg(cmd, ',') FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND policyname = 'Local images: owners, shared images and posted captions')
  UNION ALL SELECT 'the bucket is still private', 'false',
    (SELECT public::text FROM storage.buckets WHERE id = 'nonchalant-local-images')
  UNION ALL SELECT 'image rows stay private: signed-out visitors cannot read additional_context of private images', '0',
    (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND tablename = 'images'
      AND (qual ILIKE '%posted_at%' OR qual ILIKE '%captions%'))
  UNION ALL SELECT '030 still applies: signed-in users cannot read jobs directly', 'false',
    has_table_privilege('authenticated', 'public.caption_generation_jobs', 'SELECT')::text
  UNION ALL SELECT '032 still applies: RLS on captions, votes and saves', 'true|true|true',
    (SELECT string_agg(relrowsecurity::text, '|' ORDER BY relname) FROM pg_class WHERE oid IN
      ('public.captions'::regclass, 'public.caption_votes'::regclass, 'public.caption_saves'::regclass))
)
SELECT name AS check, expected, actual, CASE WHEN actual = expected THEN 'ok' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;

-- Right after applying 036 this should be 0: no caption is posted until someone presses Post.
SELECT count(*) AS posted_captions FROM public.captions WHERE posted_at IS NOT NULL;
