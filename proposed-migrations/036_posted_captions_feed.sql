-- PROPOSED MIGRATION. NOT APPLIED. Deliberate publishing ("Post") and a Newest feed.
-- Requires 030-032. Leaves 030-035 untouched.
--
-- Problem: captions.is_public alone cannot mean "posted". Imported course data contains public
-- captions on private images, and since 032 a public caption is visible to others only when its
-- image is public or shared, so a Post from Funnybone was invisible to everyone but its author.
-- Making those images public would expose their whole row, including images.additional_context
-- (the nudge) and cached image descriptions, so that is not done.
--
-- What this adds:
--   1. captions.posted_at, set only by public.set_caption_posted() when the author posts. No
--      backfill: existing rows keep NULL, so no imported caption becomes visible.
--      "Posted" means is_public = true AND posted_at IS NOT NULL.
--   2. A SELECT policy making posted captions visible to everyone. Votes and saves already
--      allow any caption the caller can see (032), so others can now vote on and save them.
--      Image rows stay private: no images policy or grant changes.
--   3. get_posted_caption_feed() / get_posted_caption(): the Newest feed and share pages. They
--      return only feed fields (caption id, text, likes, posted time, image id, image URL and
--      whether the image is shared), never images.additional_context or other image data.
--   4. Image bytes: a storage.objects SELECT policy on the private local-images bucket that
--      admits one object at a time, only when its image belongs to the caller, is shared or
--      public, or has a posted caption. The bucket stays private and is never listed wholesale.
BEGIN;

-- 1. Posting time
ALTER TABLE public.captions ADD COLUMN posted_at timestamp with time zone;
COMMENT ON COLUMN public.captions.posted_at IS
  'When the author deliberately posted the caption (set_caption_posted). NULL: never posted.';
-- Column-level UPDATE stays limited to is_public and modified_by_user_id (032), so only
-- set_caption_posted() can set posted_at, always to the server's now().
CREATE INDEX captions_posted_feed_idx ON public.captions (posted_at DESC, id DESC)
  WHERE is_public AND posted_at IS NOT NULL;

-- 2. Posted captions are visible to everyone (in addition to the existing policies)
CREATE POLICY "Posted captions are visible to everyone" ON public.captions
  FOR SELECT TO anon, authenticated
  USING (is_public = true AND posted_at IS NOT NULL);

-- Posting and unposting. Only the signed-in, non-anonymous author can change their caption,
-- and only for an image they own or one that is already shared or public.
CREATE FUNCTION public.set_caption_posted(p_caption_id uuid, p_posted boolean)
RETURNS TABLE (caption_id uuid, is_public boolean, posted_at timestamp with time zone)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'sign_in_required' USING ERRCODE = '42501';
  END IF;
  IF p_caption_id IS NULL OR p_posted IS NULL THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;
  PERFORM 1
    FROM public.captions c
    JOIN public.images i ON i.id = c.image_id
    WHERE c.id = p_caption_id AND c.profile_id = v_uid
      AND (i.profile_id = v_uid OR i.is_common_use OR i.is_public)
    FOR UPDATE OF c;
  IF NOT FOUND THEN
    -- Same answer for a missing caption and someone else's, so nothing is revealed.
    RAISE EXCEPTION 'caption_not_found' USING ERRCODE = 'P0002';
  END IF;
  RETURN QUERY
  UPDATE public.captions c SET
    is_public = p_posted,
    -- Posting an already posted caption keeps its original time; unposting clears it.
    posted_at = CASE WHEN NOT p_posted THEN NULL
                     WHEN c.is_public AND c.posted_at IS NOT NULL THEN c.posted_at
                     ELSE now() END,
    modified_by_user_id = v_uid
  WHERE c.id = p_caption_id
  RETURNING c.id, c.is_public, c.posted_at;
END;
$$;

-- 3. Feed fields only. Newest first, ties broken by id, so pages never overlap or skip.
CREATE FUNCTION public.get_posted_caption_feed(
  p_limit integer DEFAULT 24,
  p_before_posted_at timestamp with time zone DEFAULT NULL,
  p_before_id uuid DEFAULT NULL
)
RETURNS TABLE (
  caption_id uuid,
  content text,
  like_count bigint,
  posted_at timestamp with time zone,
  image_id uuid,
  image_url text,
  is_common_use boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id, c.content::text, c.like_count, c.posted_at, i.id, i.url, coalesce(i.is_common_use, false)
  FROM public.captions c
  JOIN public.images i ON i.id = c.image_id
  WHERE c.is_public AND c.posted_at IS NOT NULL
    AND (p_before_posted_at IS NULL
      OR (c.posted_at, c.id) < (p_before_posted_at,
        coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  ORDER BY c.posted_at DESC, c.id DESC
  LIMIT least(greatest(coalesce(p_limit, 24), 1), 50)
$$;

CREATE FUNCTION public.get_posted_caption(p_caption_id uuid)
RETURNS TABLE (
  caption_id uuid,
  content text,
  like_count bigint,
  posted_at timestamp with time zone,
  image_id uuid,
  image_url text,
  is_common_use boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id, c.content::text, c.like_count, c.posted_at, i.id, i.url, coalesce(i.is_common_use, false)
  FROM public.captions c
  JOIN public.images i ON i.id = c.image_id
  WHERE c.id = p_caption_id AND c.is_public AND c.posted_at IS NOT NULL
$$;

-- 4. Image bytes for the local caption API's private bucket. An object name is
-- content/<sha256>; the images row that uses it has url ending in /local-images/<name>.
CREATE FUNCTION public.can_read_local_image_object(p_name text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(p_name ~ '^content/[0-9a-f]{64}$', false) AND EXISTS (
    SELECT 1 FROM public.images i
    WHERE right(i.url, length(p_name) + 14) = '/local-images/' || p_name
      AND (
        (i.profile_id = auth.uid()
          AND NOT coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false))
        OR i.is_common_use OR i.is_public
        OR EXISTS (SELECT 1 FROM public.captions c
                   WHERE c.image_id = i.id AND c.is_public AND c.posted_at IS NOT NULL)
      )
  )
$$;

CREATE POLICY "Local images: owners, shared images and posted captions" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'nonchalant-local-images' AND public.can_read_local_image_object(name));

REVOKE ALL ON FUNCTION public.set_caption_posted(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_caption_posted(uuid, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.get_posted_caption_feed(integer, timestamp with time zone, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_posted_caption_feed(integer, timestamp with time zone, uuid)
  TO anon, authenticated;
REVOKE ALL ON FUNCTION public.get_posted_caption(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_posted_caption(uuid) TO anon, authenticated;
-- Policies run as the caller, so the storage policy's helper must be executable by both roles.
REVOKE ALL ON FUNCTION public.can_read_local_image_object(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_read_local_image_object(text) TO anon, authenticated;

COMMIT;
