-- PROPOSED MIGRATION. NOT APPLIED. Option 3b: make "one active caption job per owner and image"
-- atomic in the database, so it holds across any number of API processes. The local API already
-- enforces this with an in-process lock (src/utils/image-submission-lock.ts), which is only
-- atomic for a single process. Verified by database/rls-verification/verify-active-job.sh.
--
-- OPTIONAL. Apply after 030. Same signature and behavior as migration 011, plus, before anything
-- is inserted:
--   1. a transaction-scoped advisory lock per owner and image, taken in a fixed order;
--   2. a re-check of the idempotency key under the lock, so a simultaneous retry of the same
--      request returns the same job instead of being refused;
--   3. a refusal (generation_in_progress) if that owner already has a queued or running task
--      for any of the images.
-- Idempotency compares requests without contextSnapshots, which the server adds at submission.
BEGIN;

CREATE OR REPLACE FUNCTION public.submit_caption_generation_job(
  p_user_id UUID, p_client_id TEXT, p_idempotency_key TEXT, p_request JSONB, p_tasks JSONB
) RETURNS UUID LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_job_id UUID;
  v_existing public.caption_generation_jobs;
  v_task JSONB;
  v_image_id UUID;
  v_request_id BIGINT;
  v_chain_id BIGINT;
  v_owner TEXT := coalesce('user:' || p_user_id::text, 'client:' || p_client_id);
BEGIN
  IF p_tasks IS NULL OR jsonb_typeof(p_tasks) <> 'array' OR jsonb_array_length(p_tasks) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'A job must contain between 1 and 100 image/flavor tasks';
  END IF;

  FOR v_image_id IN SELECT DISTINCT (value->>'imageId')::UUID FROM jsonb_array_elements(p_tasks) ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('caption-job:' || v_owner || ':' || v_image_id::text, 0));
  END LOOP;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.caption_generation_jobs
      WHERE idempotency_key = p_idempotency_key
        AND user_id IS NOT DISTINCT FROM p_user_id AND client_id IS NOT DISTINCT FROM p_client_id;
    IF FOUND THEN
      IF (v_existing.request - 'contextSnapshots') <> (p_request - 'contextSnapshots') THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Idempotency key already used with different inputs';
      END IF;
      RETURN v_existing.id;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.caption_generation_tasks tasks
      JOIN public.caption_generation_jobs jobs ON jobs.id = tasks.job_id
    WHERE tasks.status IN ('queued', 'running')
      AND tasks.image_id IN (SELECT (value->>'imageId')::UUID FROM jsonb_array_elements(p_tasks))
      AND jobs.user_id IS NOT DISTINCT FROM p_user_id AND jobs.client_id IS NOT DISTINCT FROM p_client_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'generation_in_progress';
  END IF;

  INSERT INTO public.caption_generation_jobs (user_id, client_id, idempotency_key, request)
    VALUES (p_user_id, p_client_id, p_idempotency_key, p_request)
    ON CONFLICT DO NOTHING RETURNING id INTO v_job_id;
  IF v_job_id IS NULL THEN
    -- The same key was used for a different image at the same moment (a different lock).
    SELECT * INTO STRICT v_existing FROM public.caption_generation_jobs
      WHERE idempotency_key = p_idempotency_key
        AND user_id IS NOT DISTINCT FROM p_user_id AND client_id IS NOT DISTINCT FROM p_client_id;
    IF (v_existing.request - 'contextSnapshots') <> (p_request - 'contextSnapshots') THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Idempotency key already used with different inputs';
    END IF;
    RETURN v_existing.id;
  END IF;

  FOR v_image_id IN SELECT DISTINCT (value->>'imageId')::UUID FROM jsonb_array_elements(p_tasks) LOOP
    INSERT INTO public.caption_requests (image_id, profile_id, created_by_user_id, modified_by_user_id,
      created_by_client_id, modified_by_client_id)
      VALUES (v_image_id, p_user_id, p_user_id, p_user_id, p_client_id, p_client_id)
      RETURNING id INTO v_request_id;
    FOR v_task IN SELECT value FROM jsonb_array_elements(p_tasks) WHERE (value->>'imageId')::UUID = v_image_id LOOP
      INSERT INTO public.llm_prompt_chains (caption_request_id, created_by_user_id, modified_by_user_id,
        created_by_client_id, modified_by_client_id)
        VALUES (v_request_id, p_user_id, p_user_id, p_client_id, p_client_id)
        RETURNING id INTO v_chain_id;
      INSERT INTO public.caption_generation_tasks (job_id, image_id, humor_flavor_id,
        caption_request_id, llm_prompt_chain_id, caption_count, steps)
        VALUES (v_job_id, v_image_id, (v_task->>'humorFlavorId')::BIGINT, v_request_id,
          v_chain_id, (v_task->>'captionCount')::INTEGER, v_task->'steps');
    END LOOP;
  END LOOP;
  RETURN v_job_id;
END;
$$;

-- CREATE OR REPLACE keeps the function's existing privileges; 030 sets them.

COMMIT;

-- The API already maps this error to its 409 generation_in_progress response
-- (src/utils/caption-jobs.ts, insertCaptionJob).
