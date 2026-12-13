-- READ-ONLY preflight for 036. Run in the Supabase SQL Editor. Every row should say ok.
WITH checks(name, expected, actual) AS (
  SELECT 'running as postgres (SQL Editor)', 'postgres', current_user::text
  UNION ALL SELECT 'captions has no posted_at column yet', 'false',
    (EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'captions' AND column_name = 'posted_at'))::text
  UNION ALL SELECT '032 is applied: RLS is on for captions', 'true',
    (SELECT relrowsecurity::text FROM pg_class WHERE oid = 'public.captions'::regclass)
  UNION ALL SELECT '032 is applied: signed-in users may update only is_public, modified_by_user_id', 'false|true',
    has_table_privilege('authenticated', 'public.captions', 'UPDATE')::text || '|'
      || has_column_privilege('authenticated', 'public.captions', 'is_public', 'UPDATE')::text
  UNION ALL SELECT '030 is applied: signed-in users cannot read jobs directly', 'false',
    has_table_privilege('authenticated', 'public.caption_generation_jobs', 'SELECT')::text
  UNION ALL SELECT 'the local images bucket exists and is private', 'false',
    (SELECT coalesce(max(public::text), 'missing') FROM storage.buckets WHERE id = 'nonchalant-local-images')
  UNION ALL SELECT 'RLS is on for storage.objects', 'true',
    (SELECT relrowsecurity::text FROM pg_class WHERE oid = 'storage.objects'::regclass)
  UNION ALL SELECT 'no existing storage policy for the local images bucket', '0',
    (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects'
      AND (qual ILIKE '%nonchalant-local-images%' OR with_check ILIKE '%nonchalant-local-images%'))
  UNION ALL SELECT 'none of the new functions exist yet', '0',
    (SELECT count(*)::text FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN
      ('set_caption_posted', 'get_posted_caption_feed', 'get_posted_caption', 'can_read_local_image_object'))
  UNION ALL SELECT 'votes and saves still require a visible caption (032 policies present)', '2',
    (SELECT count(*)::text FROM pg_policies WHERE schemaname = 'public' AND policyname IN
      ('Users vote as themselves on captions they can see', 'Users save captions they can see'))
)
SELECT name AS check, expected, actual, CASE WHEN actual = expected THEN 'ok' ELSE 'MISMATCH' END AS result
FROM checks ORDER BY result DESC, name;

-- For information (read-only): public captions that would stay hidden because they were never
-- posted through the new action. Expect your two earlier Funnybone posts among them.
SELECT count(*) AS public_captions_on_private_images
FROM public.captions c JOIN public.images i ON i.id = c.image_id
WHERE c.is_public AND NOT coalesce(i.is_public, false) AND NOT coalesce(i.is_common_use, false);
