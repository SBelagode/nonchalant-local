-- PROPOSED MIGRATION. NOT APPLIED. Review and approve before running it on your development
-- project, and only then enable LOCAL_ALLOW_PAID_LLM_CALLS. Verified on a schema-only copy of the
-- restored database by database/rls-verification/verify.sh.
--
-- REQUIRED before LOCAL_ALLOW_PAID_LLM_CALLS=true. In the restored database, anon and authenticated
-- have GRANT ALL on these tables and RLS is off, so anyone holding the public anon key can:
--   * read every prompt, rendered context (nudges) and model output in llm_model_responses;
--   * rewrite prompt templates, models and providers that the paid worker will run;
--   * call the caption-job and image-hash functions meant for the service role.
-- After this migration the caption pipeline still works: the API and worker use the service role,
-- which bypasses RLS, and its anon/user reads of configuration stay allowed. Funnybone does not
-- read or write any of these tables. Captions are handled separately, in 032.
BEGIN;

-- 1. Prompt logs and per-request pipeline rows: backend only.
ALTER TABLE public.llm_model_responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.llm_prompt_chains ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caption_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_caption_mappings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.llm_model_responses, public.llm_prompt_chains, public.caption_requests,
  public.study_caption_mappings FROM PUBLIC, anon, authenticated;

-- 2. Pipeline configuration and prompt inputs: readable, never writable, by clients.
--    (The worker reads terms, examples and contexts with the anon key; submission reads flavors,
--    steps and models with the user's JWT.) Edit prompts with the dashboard or service role.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['humor_flavors', 'humor_flavor_steps', 'humor_flavor_mix',
    'humor_flavor_step_types', 'llm_models', 'llm_providers', 'llm_input_types',
    'llm_output_types', 'terms', 'caption_examples', 'community_contexts'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
    EXECUTE format('DROP POLICY IF EXISTS "Pipeline configuration is readable" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Pipeline configuration is readable" ON public.%I '
      'FOR SELECT TO anon, authenticated USING (true)', t);
  END LOOP;
END $$;

-- 3. Job and image-hash state: service role only, as migrations 011 and 028 intended.
REVOKE ALL ON public.caption_generation_jobs, public.caption_generation_tasks,
  public.image_content_assets, public.image_content_hashes FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION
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
  FROM PUBLIC, anon, authenticated;

-- 4. A view owned by postgres bypasses RLS on the tables it reads.
DO $$
BEGIN
  IF to_regclass('public.v_richest_image_dedup') IS NOT NULL THEN
    REVOKE ALL ON public.v_richest_image_dedup FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

COMMIT;
