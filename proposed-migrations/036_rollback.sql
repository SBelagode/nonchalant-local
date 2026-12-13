-- Rollback for 036. Restores the prior state exactly. Posting times are lost; captions keep
-- their is_public value, so a posted caption on a private image becomes visible only to its
-- author again (as before 036). Votes and saves already cast are kept.
BEGIN;
DROP POLICY IF EXISTS "Local images: owners, shared images and posted captions" ON storage.objects;
DROP POLICY IF EXISTS "Posted captions are visible to everyone" ON public.captions;
DROP FUNCTION IF EXISTS public.can_read_local_image_object(text);
DROP FUNCTION IF EXISTS public.get_posted_caption(uuid);
DROP FUNCTION IF EXISTS public.get_posted_caption_feed(integer, timestamp with time zone, uuid);
DROP FUNCTION IF EXISTS public.set_caption_posted(uuid, boolean);
DROP INDEX IF EXISTS public.captions_posted_feed_idx;
ALTER TABLE public.captions DROP COLUMN IF EXISTS posted_at;
COMMIT;
