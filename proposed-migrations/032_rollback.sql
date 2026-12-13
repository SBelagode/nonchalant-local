-- ROLLBACK for 032_enable_captions_rls.sql. Restores the restored database's original state for
-- captions, caption_votes, caption_saves and reported_captions: RLS off, GRANT ALL to anon and
-- authenticated, none of 032's policies or constraints, and the original function settings.
-- The five original caption policies and three report policies existed before 032 and stay.
-- Changes no rows.
BEGIN;

-- Column-level grants are separate from table grants, so they are removed explicitly.
REVOKE UPDATE (is_public, modified_by_user_id) ON public.captions FROM authenticated;
REVOKE INSERT (caption_id, profile_id, vote_value) ON public.caption_votes FROM authenticated;
REVOKE INSERT (caption_id, profile_id) ON public.caption_saves FROM authenticated;

DROP POLICY IF EXISTS "Visitors can view public captions on shared images" ON public.captions;
ALTER TABLE public.captions DISABLE ROW LEVEL SECURITY;
GRANT ALL ON public.captions TO anon, authenticated;

ALTER FUNCTION public.caption_like_counter_tg() SECURITY INVOKER RESET search_path;
ALTER FUNCTION public.can_access_image(uuid) RESET search_path;
ALTER FUNCTION public.can_access_caption(uuid) RESET search_path;
ALTER FUNCTION public.can_access_caption(text) RESET search_path;

DROP POLICY IF EXISTS "Users view their own votes" ON public.caption_votes;
DROP POLICY IF EXISTS "Users vote as themselves on captions they can see" ON public.caption_votes;
DROP POLICY IF EXISTS "Users delete their own votes" ON public.caption_votes;
ALTER TABLE public.caption_votes DROP CONSTRAINT IF EXISTS caption_votes_vote_value_check,
  DROP CONSTRAINT IF EXISTS caption_votes_one_per_user_caption;
ALTER TABLE public.caption_votes DISABLE ROW LEVEL SECURITY;
GRANT ALL ON public.caption_votes TO anon, authenticated;

DROP POLICY IF EXISTS "Users view their own saves" ON public.caption_saves;
DROP POLICY IF EXISTS "Users save captions they can see" ON public.caption_saves;
DROP POLICY IF EXISTS "Users delete their own saves" ON public.caption_saves;
ALTER TABLE public.caption_saves DISABLE ROW LEVEL SECURITY;
GRANT ALL ON public.caption_saves TO anon, authenticated;

ALTER TABLE public.reported_captions DISABLE ROW LEVEL SECURITY;
GRANT ALL ON public.reported_captions TO anon, authenticated;

COMMIT;
