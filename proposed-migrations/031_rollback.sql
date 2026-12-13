-- ROLLBACK for 031_one_active_caption_job_per_image.sql. Restores submit_caption_generation_job
-- exactly as it is in the restored database (copied verbatim from its schema dump, identical to
-- migration 011). Privileges are kept by CREATE OR REPLACE. Changes no rows.
BEGIN;

CREATE OR REPLACE FUNCTION public.submit_caption_generation_job(p_user_id uuid, p_client_id text, p_idempotency_key text, p_request jsonb, p_tasks jsonb) RETURNS uuid
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
DECLARE
  v_job_id UUID;
  v_existing public.caption_generation_jobs;
  v_task JSONB;
  v_image_id UUID;
  v_request_id BIGINT;
  v_chain_id BIGINT;
BEGIN
  IF p_tasks IS NULL OR jsonb_typeof(p_tasks) <> 'array' OR jsonb_array_length(p_tasks) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'A job must contain between 1 and 100 image/flavor tasks';
  END IF;
  INSERT INTO public.caption_generation_jobs (user_id, client_id, idempotency_key, request)
    VALUES (p_user_id, p_client_id, p_idempotency_key, p_request)
    ON CONFLICT DO NOTHING RETURNING id INTO v_job_id;
  IF v_job_id IS NULL THEN
    SELECT * INTO STRICT v_existing FROM public.caption_generation_jobs
      WHERE idempotency_key = p_idempotency_key
        AND user_id IS NOT DISTINCT FROM p_user_id AND client_id IS NOT DISTINCT FROM p_client_id;
    IF v_existing.request <> p_request THEN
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

COMMIT;
