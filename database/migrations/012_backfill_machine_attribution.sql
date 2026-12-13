-- Some environments already use auth_clients but never received the older
-- api_clients-based machine-attribution migration. Catch them up without
-- recreating legacy auth tables or changing existing user attribution.
BEGIN;

DO $$
DECLARE
  target_table TEXT;
  target_column TEXT;
BEGIN
  FOREACH target_table IN ARRAY ARRAY[
    'caption_requests', 'captions', 'image_humor_potential_scores', 'images',
    'llm_model_responses', 'llm_prompt_chains', 'studies',
    'study_caption_mappings', 'study_image_set_image_mappings', 'study_image_sets'
  ] LOOP
    IF to_regclass(format('public.%I', target_table)) IS NULL THEN
      CONTINUE;
    END IF;

    EXECUTE format(
      'ALTER TABLE public.%I
         ADD COLUMN IF NOT EXISTS created_by_client_id TEXT REFERENCES public.auth_clients(client_id),
         ADD COLUMN IF NOT EXISTS modified_by_client_id TEXT REFERENCES public.auth_clients(client_id)',
      target_table
    );

    FOR target_column IN
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = target_table
        AND column_name IN ('profile_id', 'created_by_user_id', 'modified_by_user_id')
        AND is_nullable = 'NO'
    LOOP
      EXECUTE format('ALTER TABLE public.%I ALTER COLUMN %I DROP NOT NULL',
        target_table, target_column);
    END LOOP;
  END LOOP;
END;
$$;

COMMIT;
