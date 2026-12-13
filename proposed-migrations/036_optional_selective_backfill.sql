-- OPTIONAL, SELECTIVE backfill for 036. Not needed: reposting a caption from Funnybone (Unpost,
-- then Post) does the same thing through the normal path. Use this only for specific captions
-- you deliberately posted before 036, never for imported data.
--
-- 1. Put your own caption ids and your user id below. 2. Run the SELECT preview alone and check
-- every row says 'eligible'. 3. Run the whole block; it refuses to change anything unless every
-- listed caption is yours, public, unposted, and on your own (or a shared/public) image.
WITH wanted(caption_id) AS (VALUES
  ('00000000-0000-0000-0000-000000000000'::uuid)
), me AS (SELECT '00000000-0000-0000-0000-000000000000'::uuid AS user_id)
SELECT w.caption_id,
  CASE WHEN c.id IS NULL THEN 'not found'
       WHEN c.profile_id <> me.user_id THEN 'not yours'
       WHEN NOT c.is_public THEN 'not public'
       WHEN c.posted_at IS NOT NULL THEN 'already posted'
       WHEN NOT (i.profile_id = me.user_id OR i.is_common_use OR i.is_public) THEN 'image not yours'
       ELSE 'eligible' END AS status
FROM wanted w CROSS JOIN me
LEFT JOIN public.captions c ON c.id = w.caption_id
LEFT JOIN public.images i ON i.id = c.image_id;

-- BEGIN;
-- DO $$
-- DECLARE v_user uuid := '00000000-0000-0000-0000-000000000000';
--         v_ids uuid[] := ARRAY['00000000-0000-0000-0000-000000000000']::uuid[];
--         v_count integer;
-- BEGIN
--   UPDATE public.captions c SET posted_at = now()
--   FROM public.images i
--   WHERE c.id = ANY (v_ids) AND i.id = c.image_id AND c.profile_id = v_user AND c.is_public
--     AND c.posted_at IS NULL AND (i.profile_id = v_user OR i.is_common_use OR i.is_public);
--   GET DIAGNOSTICS v_count = ROW_COUNT;
--   IF v_count <> cardinality(v_ids) THEN
--     RAISE EXCEPTION 'Only % of % captions were eligible; nothing was changed', v_count, cardinality(v_ids);
--   END IF;
-- END $$;
-- COMMIT;
