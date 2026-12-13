-- Staging-only alignment to the production public schema reviewed on 2026-10-03.
-- Target project: <course-project-ref>; source: <course-project-ref>.
-- User requested a backup after the initial run, then restored staging.
-- Reapplication is backed by a verified 375-row archive and removed-column exports.
-- Backup: .data/backups/20261003-staging-removed-tables/export-<course-project-ref>-2026-10-03T20-50-31-483Z/
-- Removes 9 tables (375 rows at inspection), 3 views, 3 shared-table columns,
-- and 30 functions; aligns other reviewed schema definitions and privileges.
-- Retains select_random_images because src/utils/select-db-images.ts uses it.
-- Production and managed auth/storage schemas are outside this migration.
-- Refuses production's migration history and uses RESTRICT for every drop.
BEGIN;
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '15s';
SET LOCAL search_path = public, extensions, pg_catalog;
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                 WHERE version = '20261002213135') THEN
    RAISE EXCEPTION 'Expected staging performance migration; refusing a different database';
  END IF;
  IF EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
             WHERE version = '20261003162129') THEN
    RAISE EXCEPTION 'Production migration detected; refusing to modify production';
  END IF;
END;
$guard$;

-- Confirm the affected values still match the verified local export.
LOCK TABLE public.caption_example_categories, public.experiment_findings, public.experiments, public.image_pipeline, public.image_reaction_profiles, public.reaction_joke_shares, public.reaction_joke_workshops, public.sidechat_clusterings, public.sidechat_comments, public.caption_examples, public.humor_flavors, public.profiles IN ACCESS EXCLUSIVE MODE;
DO $backup_guard$
BEGIN
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.caption_example_categories) t) <> '48c21a7a41f5154f20658eab747f512b' THEN
    RAISE EXCEPTION 'Affected data changed since backup: caption_example_categories; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.experiment_findings) t) <> 'd41d8cd98f00b204e9800998ecf8427e' THEN
    RAISE EXCEPTION 'Affected data changed since backup: experiment_findings; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.experiments) t) <> 'a65f5fc91e0e65b9201d4cfbd1051f2b' THEN
    RAISE EXCEPTION 'Affected data changed since backup: experiments; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.image_pipeline) t) <> 'd41d8cd98f00b204e9800998ecf8427e' THEN
    RAISE EXCEPTION 'Affected data changed since backup: image_pipeline; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.image_reaction_profiles) t) <> '8bfa33c773d96756778d950b8ab5c1b3' THEN
    RAISE EXCEPTION 'Affected data changed since backup: image_reaction_profiles; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.reaction_joke_shares) t) <> '6d31e6978793317ccd3e597055277670' THEN
    RAISE EXCEPTION 'Affected data changed since backup: reaction_joke_shares; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.reaction_joke_workshops) t) <> '92abbba0bbf382f1948e9f57a9bbd7cd' THEN
    RAISE EXCEPTION 'Affected data changed since backup: reaction_joke_workshops; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.sidechat_clusterings) t) <> '5cb806bf7b3c465a0537f7c920962fee' THEN
    RAISE EXCEPTION 'Affected data changed since backup: sidechat_clusterings; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY row_to_json(t)::text),'')) FROM (SELECT * FROM public.sidechat_comments) t) <> '08e0158b5d6a4859fa3e7200928685cd' THEN
    RAISE EXCEPTION 'Affected data changed since backup: sidechat_comments; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY id),'')) FROM (SELECT id,caption_example_category_id FROM public.caption_examples) t) <> 'bca8f4e33b9dbde6e8ad6477bdbf5da2' THEN
    RAISE EXCEPTION 'Affected data changed since backup: caption_examples; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY id),'')) FROM (SELECT id,is_pinned FROM public.humor_flavors) t) <> '9ff4e76d0f149af171edc567da2dbf09' THEN
    RAISE EXCEPTION 'Affected data changed since backup: humor_flavors; export again before alignment';
  END IF;
  IF (SELECT md5(COALESCE(string_agg(row_to_json(t)::text,chr(10) ORDER BY id),'')) FROM (SELECT id,is_student_brain_member FROM public.profiles) t) <> 'd5357b38239d3cfc4914636caa511dbc' THEN
    RAISE EXCEPTION 'Affected data changed since backup: profiles; export again before alignment';
  END IF;
END;
$backup_guard$;

-- Remove staging-only triggers before their functions and columns.
DROP TRIGGER "trg_set_modified_datetime_utc_humor_flavor_steps" ON public."humor_flavor_steps" RESTRICT;
DROP TRIGGER "apply_whitelist_membership" ON public."profiles" RESTRICT;

-- Remove staging-only views.
DROP VIEW public."experiment_scorecards", public."v_caption_controversy", public."v_caption_trending_week" RESTRICT;

-- Remove three staging-only columns on retained tables (their values are lost).
ALTER TABLE public."caption_examples" DROP COLUMN "caption_example_category_id" RESTRICT;
ALTER TABLE public."humor_flavors" DROP COLUMN "is_pinned" RESTRICT;
ALTER TABLE public."profiles" DROP COLUMN "is_student_brain_member" RESTRICT;

-- Remove nine staging-only tables together so their internal dependencies resolve.
DROP TABLE public."caption_example_categories", public."experiment_findings", public."experiments", public."image_pipeline", public."image_reaction_profiles", public."reaction_joke_shares", public."reaction_joke_workshops", public."sidechat_clusterings", public."sidechat_comments" RESTRICT;

-- Remove staging-only functions, retaining the currently used image-selection RPC.
DROP FUNCTION public."admin_caption_requests_recent"(lim integer),
  public."admin_captions_per_day"(days_back integer),
  public."admin_controversial_captions"(lim integer),
  public."admin_humor_flavors_with_stats"(),
  public."admin_profiles_with_stats"(lim integer),
  public."admin_rating_by_flavor"(lim integer, min_votes integer),
  public."admin_rating_summary"(),
  public."admin_top_captions"(n integer),
  public."admin_top_flavors"(lim integer),
  public."admin_top_models"(lim integer),
  public."admin_top_rated_captions"(lim integer),
  public."admin_top_voters"(lim integer),
  public."admin_users_per_day"(days_back integer),
  public."admin_vote_distribution"(),
  public."admin_vote_summary"(),
  public."admin_votes_by_flavor"(),
  public."admin_votes_daily"(days_back integer),
  public."admin_votes_per_day"(days_back integer),
  public."api_humor_flavor_stats_payload"(),
  public."apply_whitelist_membership"(),
  public."auto_grant_superadmin"(),
  public."db_get_caption_summary"(),
  public."db_get_caption_volume_by_day"(days_back integer),
  public."db_get_flavor_engagement_stats"(),
  public."db_get_model_performance_stats"(),
  public."duplicate_flavor_with_steps"(p_original_id integer, p_new_slug text, p_user_id uuid),
  public."get_daily_activity"(days_count integer),
  public."get_top_contributors"(limit_count integer),
  public."get_total_likes"(),
  public."set_updated_at"() RESTRICT;

-- Add production columns; synchronize existing study visibility values.
ALTER TABLE public."captions" ADD COLUMN "image_alignment_score" numeric;
ALTER TABLE public."captions" ADD COLUMN "image_alignment_score_reasoning" json;
ALTER TABLE public."studies" ADD COLUMN "is_hidden" boolean DEFAULT false NOT NULL;
UPDATE public.studies SET is_hidden = is_private WHERE is_hidden IS DISTINCT FROM is_private;
ALTER TABLE public."caption_votes" ALTER COLUMN "is_from_study" DROP NOT NULL;
ALTER TABLE public."captions" ALTER COLUMN "created_datetime_utc" SET DEFAULT now();
ALTER TABLE public."captions" ALTER COLUMN "modified_datetime_utc" SET DEFAULT now();
ALTER TABLE public."nonchalant_api_logs" ALTER COLUMN "auth_client_id" SET NOT NULL;

-- Rename equivalent constraints and indexes instead of rebuilding them.
ALTER TABLE public."demographic_user_responses" RENAME CONSTRAINT "demographic_user_response_pkey" TO "demographic_user_responses_pkey";
ALTER TABLE public."demographic_user_responses" RENAME CONSTRAINT "demographic_user_response_user_id_fkey" TO "demographic_user_responses_user_id_fkey";
ALTER INDEX public."demographic_answer_question_mapping_answer_id_idx" RENAME TO "demographic_mapping_answer_id_idx";
ALTER INDEX public."demographic_answer_question_mapping_question_id_idx" RENAME TO "demographic_mapping_question_id_idx";
ALTER INDEX public."demographic_user_responses_answer_question_mapping_id_idx" RENAME TO "demographic_user_responses_mapping_id_idx";

-- Remove remaining staging-only constraints/indexes on retained tables.
ALTER TABLE public."image_humor_potential_scores" DROP CONSTRAINT "image_humor_potential_scores_created_by_client_id_fkey" RESTRICT;
ALTER TABLE public."image_humor_potential_scores" DROP CONSTRAINT "image_humor_potential_scores_created_by_user_id_fkey" RESTRICT;
ALTER TABLE public."image_humor_potential_scores" DROP CONSTRAINT "image_humor_potential_scores_modified_by_client_id_fkey" RESTRICT;
ALTER TABLE public."image_humor_potential_scores" DROP CONSTRAINT "image_humor_potential_scores_modified_by_user_id_fkey" RESTRICT;
ALTER TABLE public."sidechat_posts" DROP CONSTRAINT "sidechat_posts_pkey" RESTRICT;
DROP INDEX public."caption_votes_caption_id_idx" RESTRICT;
DROP INDEX public."captions_image_id_idx" RESTRICT;
ALTER TABLE public."image_humor_potential_prompts" ADD CONSTRAINT "image_humor_potential_prompts_created_by_client_id_fkey" FOREIGN KEY (created_by_client_id) REFERENCES auth_clients(client_id);
ALTER TABLE public."image_humor_potential_prompts" ADD CONSTRAINT "image_humor_potential_prompts_modified_by_client_id_fkey" FOREIGN KEY (modified_by_client_id) REFERENCES auth_clients(client_id);

-- Match production identity sequence names/ownership; preserve staging IDs.
ALTER TABLE public.community_context_tags ALTER COLUMN id DROP IDENTITY;
CREATE SEQUENCE public.community_context_tags_id_seq AS integer START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE;
ALTER SEQUENCE public.community_context_tags_id_seq OWNED BY public.community_context_tags.id;
ALTER TABLE public.community_context_tags ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (SEQUENCE NAME public.community_context_tags_id_seq1 START WITH 1 INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 CACHE 1 NO CYCLE);
SELECT setval('public.community_context_tags_id_seq', GREATEST(COALESCE((SELECT max(id) FROM public.community_context_tags), 1), 1), EXISTS(SELECT 1 FROM public.community_context_tags));
SELECT setval('public.community_context_tags_id_seq1', GREATEST(COALESCE((SELECT max(id) FROM public.community_context_tags), 1), 1), EXISTS(SELECT 1 FROM public.community_context_tags));

-- Use production definitions for shared functions and the study visibility function.
CREATE OR REPLACE FUNCTION public.can_access_caption(target_caption_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
BEGIN
  RETURN EXISTS (
    SELECT 1
    FROM public.captions c
    JOIN public.images i ON c.image_id = i.id
    WHERE c.id = target_caption_id AND public.can_access_image(i.id)
  );
END; $function$;
CREATE OR REPLACE FUNCTION public.can_access_caption(target_caption_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
BEGIN
  RETURN EXISTS (
    SELECT 1
    FROM public.captions c
    JOIN public.images i ON c.image_id = i.id
    WHERE c.id = target_caption_id AND public.can_access_image(i.id)
  );
END; $function$;
CREATE OR REPLACE FUNCTION public.can_access_image(target_image_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE is_anon boolean; current_user_id uuid;
BEGIN
  is_anon := COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false);
  current_user_id := auth.uid();
  IF is_anon IS TRUE THEN
    RETURN EXISTS (SELECT 1 FROM public.images WHERE id = target_image_id AND is_common_use = true);
  END IF;
  IF public.is_superadmin(current_user_id) THEN RETURN TRUE; END IF;
  RETURN EXISTS (SELECT 1 FROM public.images
                 WHERE id = target_image_id
                   AND (profile_id = current_user_id OR is_common_use = true OR is_public = true));
END; $function$;
CREATE OR REPLACE FUNCTION public.can_access_image(target_image_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
DECLARE is_anon boolean;
BEGIN
  is_anon := COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false);
  IF is_anon IS TRUE THEN
    RETURN EXISTS (SELECT 1 FROM public.images WHERE id = target_image_id AND is_common_use = true);
  END IF;
  RETURN EXISTS (SELECT 1 FROM public.images
                 WHERE id = target_image_id
                   AND (profile_id = (SELECT auth.uid()) OR is_common_use = true OR is_public = true));
END; $function$;
CREATE OR REPLACE FUNCTION public.caption_like_counter_tg()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.captions
    SET like_count = like_count + NEW.vote_value
    WHERE id = NEW.caption_id;
    RETURN NEW;

  ELSIF TG_OP = 'DELETE' THEN
    UPDATE public.captions
    SET like_count = like_count - OLD.vote_value
    WHERE id = OLD.caption_id;
    RETURN OLD;

  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.vote_value <> OLD.vote_value THEN
      UPDATE public.captions
      SET like_count = like_count - OLD.vote_value + NEW.vote_value
      WHERE id = NEW.caption_id;
    END IF;
    RETURN NEW;
  END IF;

  RETURN NULL;
END;
$function$;
CREATE OR REPLACE FUNCTION public.check_unique_image_report(check_image_id uuid, check_profile_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
AS $function$
BEGIN
  RETURN NOT EXISTS (SELECT 1 FROM public.reported_images
                     WHERE image_id = check_image_id AND profile_id = check_profile_id);
END; $function$;
CREATE OR REPLACE FUNCTION public.is_superadmin(user_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  return public.is_superadmin(user_id::uuid);
exception
  when invalid_text_representation then
    return false;
end;
$function$;
CREATE OR REPLACE FUNCTION public.is_superadmin(user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.profiles
    where id = user_id
      and is_superadmin = true
  );
$function$;
CREATE OR REPLACE FUNCTION public.is_valid_category_image_mapping(category_id bigint, img_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.common_use_categories WHERE id = category_id)
     AND EXISTS (SELECT 1 FROM public.images WHERE id = img_id AND is_common_use = true);
END; $function$;
CREATE OR REPLACE FUNCTION public.is_valid_category_image_mapping(category_id integer, img_id text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.common_use_categories WHERE id = category_id)
     AND EXISTS (SELECT 1 FROM public.images WHERE id = img_id AND is_common_use = true);
END; $function$;
CREATE OR REPLACE FUNCTION public.is_valid_category_image_mapping(category_id integer, img_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
AS $function$
BEGIN
  RETURN EXISTS (SELECT 1 FROM public.common_use_categories WHERE id = category_id)
     AND EXISTS (SELECT 1 FROM public.images WHERE id = img_id AND is_common_use = true);
END; $function$;
CREATE OR REPLACE FUNCTION public.set_modified_datetime_utc()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  new.modified_datetime_utc := now();
  return new;
end;
$function$;
CREATE OR REPLACE FUNCTION public.smart_deactivate_news()
 RETURNS void
 LANGUAGE sql
AS $function$
  UPDATE news_snippets
  SET is_active=false
  WHERE is_active = true
    AND created_at < NOW() - INTERVAL '14 days'
    AND priority < 7;
$function$;
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN NEW.updated_at = NOW(); RETURN NEW; END; $function$;
CREATE OR REPLACE FUNCTION public.sync_study_visibility_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
  if tg_op = 'INSERT' then
    new.is_private := new.is_private or new.is_hidden;
    new.is_hidden := new.is_private;
  elsif new.is_private is distinct from old.is_private
    and new.is_hidden is distinct from old.is_hidden then
    if new.is_private is distinct from new.is_hidden then
      raise exception 'is_private and is_hidden must agree' using errcode = '23514';
    end if;
  elsif new.is_private is distinct from old.is_private then
    new.is_hidden := new.is_private;
  elsif new.is_hidden is distinct from old.is_hidden then
    new.is_private := new.is_hidden;
  end if;
  return new;
end $function$;

-- Match production policies and RLS settings; this changes staging access behavior.
DROP POLICY "Authenticated users can insert their own votes" ON public."caption_votes" RESTRICT;
DROP POLICY "Authenticated users can insert votes" ON public."caption_votes" RESTRICT;
DROP POLICY "Authenticated users can read votes" ON public."caption_votes" RESTRICT;
DROP POLICY "Users can insert their own votes" ON public."caption_votes" RESTRICT;
DROP POLICY "Allow public read access for captions" ON public."captions" RESTRICT;
DROP POLICY "Allow users to view their own captions" ON public."captions" RESTRICT;
DROP POLICY "Authenticated users can delete captions" ON public."captions" RESTRICT;
DROP POLICY "Authenticated users can insert captions" ON public."captions" RESTRICT;
DROP POLICY "Authenticated users can read captions" ON public."captions" RESTRICT;
DROP POLICY "Authenticated users can update captions" ON public."captions" RESTRICT;
DROP POLICY "captions_select_all" ON public."captions" RESTRICT;
DROP POLICY "Allow users to view their own steps" ON public."humor_flavor_steps" RESTRICT;
DROP POLICY "Public Read Steps" ON public."humor_flavor_steps" RESTRICT;
DROP POLICY "admin_all_steps" ON public."humor_flavor_steps" RESTRICT;
DROP POLICY "Allow users to view their own data" ON public."humor_flavors" RESTRICT;
DROP POLICY "admin_all_flavors" ON public."humor_flavors" RESTRICT;
DROP POLICY "Allow public read access for images" ON public."images" RESTRICT;
DROP POLICY "Allow read for authenticated users" ON public."images" RESTRICT;
DROP POLICY "Authenticated users can delete images" ON public."images" RESTRICT;
DROP POLICY "Authenticated users can insert images" ON public."images" RESTRICT;
DROP POLICY "Authenticated users can read images" ON public."images" RESTRICT;
DROP POLICY "images_select_all" ON public."images" RESTRICT;
DROP POLICY "Enable insert for authenticated users only" ON public."sidechat_posts" RESTRICT;
DROP POLICY "Enable read access for all users" ON public."sidechat_posts" RESTRICT;
DROP POLICY "Authenticated users can delete studies" ON public."studies" RESTRICT;
DROP POLICY "Authenticated users can insert studies" ON public."studies" RESTRICT;
DROP POLICY "Authenticated users can read studies" ON public."studies" RESTRICT;
DROP POLICY "Authenticated users can update studies" ON public."studies" RESTRICT;
DROP POLICY "Authenticated users can read mappings" ON public."study_caption_mappings" RESTRICT;
CREATE POLICY "Participants can read demographic mappings" ON public."demographic_answer_question_mapping" AS PERMISSIVE FOR SELECT TO "authenticated" USING (true);
CREATE POLICY "Superadmins can manage demographic mappings" ON public."demographic_answer_question_mapping" AS PERMISSIVE FOR ALL TO "authenticated" USING (is_superadmin(( SELECT auth.uid() AS uid))) WITH CHECK (is_superadmin(( SELECT auth.uid() AS uid)));
CREATE POLICY "Participants can read demographic answers" ON public."demographic_answers" AS PERMISSIVE FOR SELECT TO "authenticated" USING (true);
CREATE POLICY "Superadmins can manage demographic answers" ON public."demographic_answers" AS PERMISSIVE FOR ALL TO "authenticated" USING (is_superadmin(( SELECT auth.uid() AS uid))) WITH CHECK (is_superadmin(( SELECT auth.uid() AS uid)));
CREATE POLICY "Participants can read demographic questions" ON public."demographic_questions" AS PERMISSIVE FOR SELECT TO "authenticated" USING (true);
CREATE POLICY "Superadmins can manage demographic questions" ON public."demographic_questions" AS PERMISSIVE FOR ALL TO "authenticated" USING (is_superadmin(( SELECT auth.uid() AS uid))) WITH CHECK (is_superadmin(( SELECT auth.uid() AS uid)));
CREATE POLICY "Participants can insert their demographic responses" ON public."demographic_user_responses" AS PERMISSIVE FOR INSERT TO "authenticated" WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (EXISTS ( SELECT 1
   FROM demographic_answer_question_mapping mapping
  WHERE ((mapping.id = demographic_user_responses.answer_question_mapping_id) AND (NOT mapping.is_deleted))))));
CREATE POLICY "Participants can read their demographic responses" ON public."demographic_user_responses" AS PERMISSIVE FOR SELECT TO "authenticated" USING ((user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "Superadmins can manage demographic responses" ON public."demographic_user_responses" AS PERMISSIVE FOR ALL TO "authenticated" USING (is_superadmin(( SELECT auth.uid() AS uid))) WITH CHECK (is_superadmin(( SELECT auth.uid() AS uid)));
ALTER TABLE public."demographic_answer_question_mapping" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."demographic_answers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."demographic_questions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."demographic_user_responses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."images" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."sidechat_posts" DISABLE ROW LEVEL SECURITY;
ALTER TABLE public."study_caption_navigation_events" DISABLE ROW LEVEL SECURITY;
CREATE OR REPLACE VIEW public."v_richest_image_dedup" AS  WITH target AS (
         SELECT captions.image_id
           FROM captions
          GROUP BY captions.image_id
          ORDER BY (count(*)) DESC
         LIMIT 1
        ), norm AS (
         SELECT c.id,
            c.image_id,
            c.content,
            c.created_datetime_utc,
            lower(TRIM(BOTH FROM c.content)) AS normalized_caption
           FROM captions c
          WHERE (c.image_id IN ( SELECT target.image_id
                   FROM target))
        )
 SELECT DISTINCT ON (normalized_caption) id AS caption_id,
    image_id,
    content,
    created_datetime_utc
   FROM norm
  ORDER BY normalized_caption, created_datetime_utc;
CREATE TRIGGER sync_study_visibility_before_write BEFORE INSERT OR UPDATE OF is_private, is_hidden ON studies FOR EACH ROW EXECUTE FUNCTION sync_study_visibility_columns();

-- Match production relation and function privileges.
REVOKE DELETE ON TABLE public."demographic_answer_question_mapping" FROM "anon";
REVOKE INSERT ON TABLE public."demographic_answer_question_mapping" FROM "anon";
REVOKE REFERENCES ON TABLE public."demographic_answer_question_mapping" FROM "anon";
REVOKE SELECT ON TABLE public."demographic_answer_question_mapping" FROM "anon";
REVOKE TRIGGER ON TABLE public."demographic_answer_question_mapping" FROM "anon";
REVOKE TRUNCATE ON TABLE public."demographic_answer_question_mapping" FROM "anon";
REVOKE UPDATE ON TABLE public."demographic_answer_question_mapping" FROM "anon";
REVOKE REFERENCES ON TABLE public."demographic_answer_question_mapping" FROM "authenticated";
REVOKE TRIGGER ON TABLE public."demographic_answer_question_mapping" FROM "authenticated";
REVOKE TRUNCATE ON TABLE public."demographic_answer_question_mapping" FROM "authenticated";
REVOKE DELETE ON TABLE public."demographic_answers" FROM "anon";
REVOKE INSERT ON TABLE public."demographic_answers" FROM "anon";
REVOKE REFERENCES ON TABLE public."demographic_answers" FROM "anon";
REVOKE SELECT ON TABLE public."demographic_answers" FROM "anon";
REVOKE TRIGGER ON TABLE public."demographic_answers" FROM "anon";
REVOKE TRUNCATE ON TABLE public."demographic_answers" FROM "anon";
REVOKE UPDATE ON TABLE public."demographic_answers" FROM "anon";
REVOKE REFERENCES ON TABLE public."demographic_answers" FROM "authenticated";
REVOKE TRIGGER ON TABLE public."demographic_answers" FROM "authenticated";
REVOKE TRUNCATE ON TABLE public."demographic_answers" FROM "authenticated";
REVOKE DELETE ON TABLE public."demographic_questions" FROM "anon";
REVOKE INSERT ON TABLE public."demographic_questions" FROM "anon";
REVOKE REFERENCES ON TABLE public."demographic_questions" FROM "anon";
REVOKE SELECT ON TABLE public."demographic_questions" FROM "anon";
REVOKE TRIGGER ON TABLE public."demographic_questions" FROM "anon";
REVOKE TRUNCATE ON TABLE public."demographic_questions" FROM "anon";
REVOKE UPDATE ON TABLE public."demographic_questions" FROM "anon";
REVOKE REFERENCES ON TABLE public."demographic_questions" FROM "authenticated";
REVOKE TRIGGER ON TABLE public."demographic_questions" FROM "authenticated";
REVOKE TRUNCATE ON TABLE public."demographic_questions" FROM "authenticated";
REVOKE DELETE ON TABLE public."demographic_user_responses" FROM "anon";
REVOKE INSERT ON TABLE public."demographic_user_responses" FROM "anon";
REVOKE REFERENCES ON TABLE public."demographic_user_responses" FROM "anon";
REVOKE SELECT ON TABLE public."demographic_user_responses" FROM "anon";
REVOKE TRIGGER ON TABLE public."demographic_user_responses" FROM "anon";
REVOKE TRUNCATE ON TABLE public."demographic_user_responses" FROM "anon";
REVOKE UPDATE ON TABLE public."demographic_user_responses" FROM "anon";
REVOKE REFERENCES ON TABLE public."demographic_user_responses" FROM "authenticated";
REVOKE TRIGGER ON TABLE public."demographic_user_responses" FROM "authenticated";
REVOKE TRUNCATE ON TABLE public."demographic_user_responses" FROM "authenticated";
REVOKE DELETE ON TABLE public."nonchalant_api_endpoints" FROM "anon";
REVOKE INSERT ON TABLE public."nonchalant_api_endpoints" FROM "anon";
REVOKE REFERENCES ON TABLE public."nonchalant_api_endpoints" FROM "anon";
REVOKE SELECT ON TABLE public."nonchalant_api_endpoints" FROM "anon";
REVOKE TRIGGER ON TABLE public."nonchalant_api_endpoints" FROM "anon";
REVOKE TRUNCATE ON TABLE public."nonchalant_api_endpoints" FROM "anon";
REVOKE UPDATE ON TABLE public."nonchalant_api_endpoints" FROM "anon";
REVOKE DELETE ON TABLE public."nonchalant_api_endpoints" FROM "authenticated";
REVOKE INSERT ON TABLE public."nonchalant_api_endpoints" FROM "authenticated";
REVOKE REFERENCES ON TABLE public."nonchalant_api_endpoints" FROM "authenticated";
REVOKE TRIGGER ON TABLE public."nonchalant_api_endpoints" FROM "authenticated";
REVOKE TRUNCATE ON TABLE public."nonchalant_api_endpoints" FROM "authenticated";
REVOKE UPDATE ON TABLE public."nonchalant_api_endpoints" FROM "authenticated";
REVOKE DELETE ON TABLE public."nonchalant_api_http_methods" FROM "anon";
REVOKE INSERT ON TABLE public."nonchalant_api_http_methods" FROM "anon";
REVOKE REFERENCES ON TABLE public."nonchalant_api_http_methods" FROM "anon";
REVOKE SELECT ON TABLE public."nonchalant_api_http_methods" FROM "anon";
REVOKE TRIGGER ON TABLE public."nonchalant_api_http_methods" FROM "anon";
REVOKE TRUNCATE ON TABLE public."nonchalant_api_http_methods" FROM "anon";
REVOKE UPDATE ON TABLE public."nonchalant_api_http_methods" FROM "anon";
REVOKE DELETE ON TABLE public."nonchalant_api_http_methods" FROM "authenticated";
REVOKE INSERT ON TABLE public."nonchalant_api_http_methods" FROM "authenticated";
REVOKE REFERENCES ON TABLE public."nonchalant_api_http_methods" FROM "authenticated";
REVOKE TRIGGER ON TABLE public."nonchalant_api_http_methods" FROM "authenticated";
REVOKE TRUNCATE ON TABLE public."nonchalant_api_http_methods" FROM "authenticated";
REVOKE UPDATE ON TABLE public."nonchalant_api_http_methods" FROM "authenticated";
REVOKE DELETE ON TABLE public."nonchalant_api_logs" FROM "anon";
REVOKE INSERT ON TABLE public."nonchalant_api_logs" FROM "anon";
REVOKE REFERENCES ON TABLE public."nonchalant_api_logs" FROM "anon";
REVOKE SELECT ON TABLE public."nonchalant_api_logs" FROM "anon";
REVOKE TRIGGER ON TABLE public."nonchalant_api_logs" FROM "anon";
REVOKE TRUNCATE ON TABLE public."nonchalant_api_logs" FROM "anon";
REVOKE UPDATE ON TABLE public."nonchalant_api_logs" FROM "anon";
REVOKE DELETE ON TABLE public."nonchalant_api_logs" FROM "authenticated";
REVOKE INSERT ON TABLE public."nonchalant_api_logs" FROM "authenticated";
REVOKE REFERENCES ON TABLE public."nonchalant_api_logs" FROM "authenticated";
REVOKE TRIGGER ON TABLE public."nonchalant_api_logs" FROM "authenticated";
REVOKE TRUNCATE ON TABLE public."nonchalant_api_logs" FROM "authenticated";
REVOKE UPDATE ON TABLE public."nonchalant_api_logs" FROM "authenticated";
GRANT EXECUTE ON FUNCTION public."sync_study_visibility_columns"() TO PUBLIC;
GRANT EXECUTE ON FUNCTION public."sync_study_visibility_columns"() TO "anon";
GRANT EXECUTE ON FUNCTION public."sync_study_visibility_columns"() TO "authenticated";
GRANT EXECUTE ON FUNCTION public."sync_study_visibility_columns"() TO "postgres";
GRANT EXECUTE ON FUNCTION public."sync_study_visibility_columns"() TO "service_role";
NOTIFY pgrst, 'reload schema';
COMMIT;
