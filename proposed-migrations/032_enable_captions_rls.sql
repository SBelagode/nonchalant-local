-- PROPOSED MIGRATION. NOT APPLIED. OPTIONAL, and independent of 030 and 031.
-- Protects captions and the tables that point at them. In the restored database RLS is off on
-- captions, caption_votes, caption_saves and reported_captions, and anon has GRANT ALL, so anyone
-- holding the public anon key can read private captions (which can quote nudges); insert, edit or
-- delete any caption; set any caption's like_count; cast votes of any value as any user, on any
-- caption; and read or delete everyone's saved captions.
--
-- After this migration:
--   captions        Readable per the five existing policies: your own, public ones on images you
--                   can see, and (new) public ones on shared or public images for visitors.
--                   Owners may change only is_public (post/unpost) and may delete their own.
--                   Clients cannot insert captions; the caption API's worker inserts them with
--                   the service role. like_count, is_featured, image_id and the rest are
--                   writable only by the service role.
--   caption_votes   Your own votes only; +1 or -1; one per user per caption; only on captions
--                   you can see. The like counter keeps working for everyone's captions.
--   caption_saves   Your own saves only, and only of captions you can see.
--   reported_captions  Its three existing policies take effect: you see your own reports,
--                   superadmins see and delete all.
--
-- Funnybone side effects, measured on the restored data: banger pages show only public captions
-- plus your own (8,342 unposted captions stop being shown to other users). Funnybone's banger
-- page keeps showing every visible caption and no longer turns a failed top-up into an error.
-- Captions with no owner (the mock API's) become invisible to every client.
BEGIN;

-- Refuses to run if existing votes would violate the new rules (nothing is changed then).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.caption_votes WHERE vote_value NOT IN (-1, 1)) THEN
    RAISE EXCEPTION 'caption_votes has values other than -1 and 1; review them first';
  END IF;
  IF EXISTS (SELECT 1 FROM public.caption_votes GROUP BY profile_id, caption_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'caption_votes has duplicate votes by one user on one caption; review them first';
  END IF;
END $$;

-- 1. Captions
ALTER TABLE public.captions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.captions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.captions TO anon, authenticated;
GRANT DELETE ON public.captions TO authenticated;
GRANT UPDATE (is_public, modified_by_user_id) ON public.captions TO authenticated;
DROP POLICY IF EXISTS "Visitors can view public captions on shared images" ON public.captions;
CREATE POLICY "Visitors can view public captions on shared images" ON public.captions
  FOR SELECT TO anon
  USING (is_public = true AND EXISTS (
    SELECT 1 FROM public.images i
    WHERE i.id = captions.image_id AND (i.is_common_use = true OR i.is_public = true)));

-- 2. Votes update captions.like_count through a trigger. With RLS on captions, a voter could not
--    update someone else's caption, so the counter runs as its owner. It only adjusts like_count
--    for the voted caption by the vote's value, which is now limited to -1 and +1.
ALTER FUNCTION public.caption_like_counter_tg() SECURITY DEFINER SET search_path = '';

-- 3. SECURITY DEFINER helpers without a fixed search_path can be hijacked; pin them.
ALTER FUNCTION public.can_access_image(uuid) SET search_path = '';
ALTER FUNCTION public.can_access_caption(uuid) SET search_path = '';
ALTER FUNCTION public.can_access_caption(text) SET search_path = '';

-- 4. Votes
ALTER TABLE public.caption_votes
  ADD CONSTRAINT caption_votes_vote_value_check CHECK (vote_value IN (-1, 1)),
  ADD CONSTRAINT caption_votes_one_per_user_caption UNIQUE (profile_id, caption_id);
ALTER TABLE public.caption_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.caption_votes FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.caption_votes TO authenticated;
GRANT INSERT (caption_id, profile_id, vote_value) ON public.caption_votes TO authenticated;
CREATE POLICY "Users view their own votes" ON public.caption_votes
  FOR SELECT TO authenticated USING (profile_id = (SELECT auth.uid()));
CREATE POLICY "Users vote as themselves on captions they can see" ON public.caption_votes
  FOR INSERT TO authenticated
  WITH CHECK (profile_id = (SELECT auth.uid())
    AND coalesce((auth.jwt() ->> 'is_anonymous')::boolean, false) = false
    AND EXISTS (SELECT 1 FROM public.captions c WHERE c.id = caption_votes.caption_id));
CREATE POLICY "Users delete their own votes" ON public.caption_votes
  FOR DELETE TO authenticated USING (profile_id = (SELECT auth.uid()));

-- 5. Saves
ALTER TABLE public.caption_saves ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.caption_saves FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.caption_saves TO authenticated;
GRANT INSERT (caption_id, profile_id) ON public.caption_saves TO authenticated;
CREATE POLICY "Users view their own saves" ON public.caption_saves
  FOR SELECT TO authenticated USING (profile_id = (SELECT auth.uid()));
CREATE POLICY "Users save captions they can see" ON public.caption_saves
  FOR INSERT TO authenticated
  WITH CHECK (profile_id = (SELECT auth.uid())
    AND EXISTS (SELECT 1 FROM public.captions c WHERE c.id = caption_saves.caption_id));
CREATE POLICY "Users delete their own saves" ON public.caption_saves
  FOR DELETE TO authenticated USING (profile_id = (SELECT auth.uid()));

-- 6. Reports: turn on the three policies the restored database already defines.
ALTER TABLE public.reported_captions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.reported_captions FROM PUBLIC, anon;

COMMIT;
