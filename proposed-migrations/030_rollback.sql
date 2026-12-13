-- ROLLBACK for 030_secure_caption_pipeline_access.sql. Restores the restored database's original
-- state: RLS off and GRANT ALL to anon/authenticated on the pipeline tables, the original grants
-- on job and image-hash tables and functions, and no "Pipeline configuration is readable" policies.
-- Roll back 031 and 032 first if they were applied. Changes no rows.
BEGIN;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['llm_model_responses', 'llm_prompt_chains', 'caption_requests',
    'study_caption_mappings', 'humor_flavors', 'humor_flavor_steps', 'humor_flavor_mix',
    'humor_flavor_step_types', 'llm_models', 'llm_providers', 'llm_input_types',
    'llm_output_types', 'terms', 'caption_examples', 'community_contexts'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "Pipeline configuration is readable" ON public.%I', t);
    EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
    EXECUTE format('GRANT ALL ON public.%I TO anon, authenticated', t);
  END LOOP;
END $$;

-- RLS stays on for these four: it was already on before 030.
GRANT ALL ON public.caption_generation_jobs, public.caption_generation_tasks,
  public.image_content_assets, public.image_content_hashes TO anon, authenticated;
GRANT ALL ON FUNCTION
  public.submit_caption_generation_job(uuid, text, text, jsonb, jsonb),
  public.claim_caption_generation_task(uuid),
  public.checkpoint_caption_generation_task(uuid, uuid, text, text[]),
  public.fail_caption_generation_task(uuid, uuid, text, boolean),
  public.dispatch_caption_generation_tasks(uuid),
  public.get_caption_generation_job(uuid, uuid, text),
  public.claim_image_content_upload(text, text),
  public.find_image_content_duplicate(text, text, uuid, text, boolean),
  public.find_ready_image_content_asset(text, text),
  public.finish_image_content_upload(uuid, uuid, text, text),
  public.release_image_content_upload(uuid, uuid)
  TO anon, authenticated;

DO $$
BEGIN
  IF to_regclass('public.v_richest_image_dedup') IS NOT NULL THEN
    GRANT ALL ON public.v_richest_image_dedup TO anon, authenticated;
  END IF;
END $$;

COMMIT;
