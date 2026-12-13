-- The database is the durable source of pending work. SQS messages are wake-ups;
-- the dispatcher can resend them after a crash without losing or duplicating captions.
BEGIN;

CREATE TABLE public.caption_generation_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES public.profiles(id),
  client_id TEXT REFERENCES public.auth_clients(client_id),
  idempotency_key TEXT CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  request JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(user_id, client_id) = 1),
  UNIQUE (user_id, idempotency_key),
  UNIQUE (client_id, idempotency_key)
);

CREATE TABLE public.caption_generation_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.caption_generation_jobs(id) ON DELETE CASCADE,
  image_id UUID NOT NULL REFERENCES public.images(id),
  humor_flavor_id BIGINT NOT NULL REFERENCES public.humor_flavors(id),
  caption_request_id BIGINT NOT NULL REFERENCES public.caption_requests(id),
  llm_prompt_chain_id BIGINT NOT NULL REFERENCES public.llm_prompt_chains(id),
  caption_count INTEGER CHECK (caption_count >= 0),
  steps JSONB NOT NULL CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) > 0),
  outputs JSONB NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(outputs) = 'array'),
  caption_ids UUID[] NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  dispatched_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (job_id, image_id, humor_flavor_id),
  CHECK (jsonb_array_length(outputs) <= jsonb_array_length(steps))
);
CREATE INDEX caption_generation_tasks_pending_idx ON public.caption_generation_tasks (available_at)
  WHERE status IN ('queued', 'running');

ALTER TABLE public.caption_generation_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.caption_generation_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.caption_generation_jobs, public.caption_generation_tasks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.caption_generation_jobs, public.caption_generation_tasks TO service_role;

-- Called only by the authenticated API, after it validates access to inputs.
-- Job, requests, chains and pending tasks commit together.
CREATE FUNCTION public.submit_caption_generation_job(
  p_user_id UUID, p_client_id TEXT, p_idempotency_key TEXT, p_request JSONB, p_tasks JSONB
) RETURNS UUID LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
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

-- A lease lasts longer than the worker's 12-minute hard timeout. Expired leases
-- are recoverable, including when a Lambda dies before recording its failure.
CREATE FUNCTION public.claim_caption_generation_task(p_task_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_task public.caption_generation_tasks;
  v_job public.caption_generation_jobs;
BEGIN
  SELECT * INTO v_task FROM public.caption_generation_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND OR v_task.status IN ('completed', 'failed') OR v_task.available_at > now()
    OR (v_task.status = 'running' AND v_task.lease_expires_at > now()) THEN
    RETURN NULL;
  END IF;
  IF v_task.attempts >= 5 THEN
    UPDATE public.caption_generation_tasks SET status = 'failed', lease_token = NULL,
      lease_expires_at = NULL, error = 'Step exceeded its retry limit', updated_at = now() WHERE id = p_task_id;
    RETURN NULL;
  END IF;
  UPDATE public.caption_generation_tasks SET status = 'running', attempts = attempts + 1,
    lease_token = gen_random_uuid(), lease_expires_at = now() + interval '13 minutes', updated_at = now()
    WHERE id = p_task_id RETURNING * INTO v_task;
  SELECT * INTO STRICT v_job FROM public.caption_generation_jobs WHERE id = v_task.job_id;
  RETURN jsonb_build_object('task', to_jsonb(v_task), 'job', to_jsonb(v_job));
END;
$$;

-- The final checkpoint, captions, and optional study mappings are one transaction.
-- A stale worker or duplicate queue delivery cannot publish captions a second time.
CREATE FUNCTION public.checkpoint_caption_generation_task(
  p_task_id UUID, p_lease_token UUID, p_output TEXT, p_captions TEXT[] DEFAULT NULL
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_task public.caption_generation_tasks;
  v_job public.caption_generation_jobs;
  v_final BOOLEAN;
  v_caption TEXT;
  v_caption_id UUID;
  v_caption_ids UUID[] := '{}';
  v_study_id BIGINT;
BEGIN
  SELECT * INTO v_task FROM public.caption_generation_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND OR v_task.status <> 'running' OR v_task.lease_token IS DISTINCT FROM p_lease_token
    OR v_task.lease_expires_at <= now() THEN RETURN FALSE; END IF;
  IF p_output IS NULL THEN RAISE EXCEPTION 'Step output is required'; END IF;
  v_final := jsonb_array_length(v_task.outputs) + 1 = jsonb_array_length(v_task.steps);
  IF v_final <> (p_captions IS NOT NULL) THEN RAISE EXCEPTION 'Captions are required only for the final step'; END IF;
  IF v_final THEN
    SELECT * INTO STRICT v_job FROM public.caption_generation_jobs WHERE id = v_task.job_id;
    v_study_id := (v_job.request->>'studyId')::BIGINT;
    FOREACH v_caption IN ARRAY p_captions LOOP
      INSERT INTO public.captions (image_id, content, is_public, profile_id, humor_flavor_id,
        caption_request_id, llm_prompt_chain_id, created_by_user_id, modified_by_user_id,
        created_by_client_id, modified_by_client_id)
        VALUES (v_task.image_id, v_caption, v_study_id IS NOT NULL, v_job.user_id, v_task.humor_flavor_id,
          v_task.caption_request_id, v_task.llm_prompt_chain_id, v_job.user_id, v_job.user_id,
          v_job.client_id, v_job.client_id) RETURNING id INTO v_caption_id;
      v_caption_ids := array_append(v_caption_ids, v_caption_id);
      IF v_study_id IS NOT NULL THEN
        INSERT INTO public.study_caption_mappings (study_id, caption_id, created_by_user_id,
          modified_by_user_id, created_by_client_id, modified_by_client_id)
          VALUES (v_study_id, v_caption_id, v_job.user_id, v_job.user_id, v_job.client_id, v_job.client_id);
      END IF;
    END LOOP;
  END IF;
  UPDATE public.caption_generation_tasks SET outputs = outputs || jsonb_build_array(p_output),
    caption_ids = v_caption_ids, status = CASE WHEN v_final THEN 'completed' ELSE 'queued' END,
    attempts = 0, lease_token = NULL, lease_expires_at = NULL, available_at = now(),
    dispatched_at = NULL, error = NULL, updated_at = now() WHERE id = p_task_id;
  RETURN TRUE;
END;
$$;

CREATE FUNCTION public.fail_caption_generation_task(
  p_task_id UUID, p_lease_token UUID, p_error TEXT, p_retryable BOOLEAN
) RETURNS VOID LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  UPDATE public.caption_generation_tasks SET
    status = CASE WHEN p_retryable AND attempts < 5 THEN 'queued' ELSE 'failed' END,
    error = left(p_error, 500), available_at = now() + make_interval(secs => LEAST(300, 15 * power(2, attempts - 1))::INTEGER),
    lease_token = NULL, lease_expires_at = NULL, dispatched_at = NULL, updated_at = now()
    WHERE id = p_task_id AND status = 'running' AND lease_token = p_lease_token AND lease_expires_at > now();
END;
$$;

-- Reserve pending wake-ups before sending. If sending crashes, the reservation
-- expires after two minutes. Locking prevents concurrent dispatchers racing.
CREATE FUNCTION public.dispatch_caption_generation_tasks(p_job_id UUID DEFAULT NULL)
RETURNS TABLE(task_id UUID) LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH pending AS (
    SELECT id FROM public.caption_generation_tasks
    WHERE (p_job_id IS NULL OR job_id = p_job_id)
      AND ((status = 'queued' AND available_at <= now()) OR (status = 'running' AND lease_expires_at <= now()))
      AND (dispatched_at IS NULL OR dispatched_at < now() - interval '2 minutes')
    ORDER BY dispatched_at NULLS FIRST, available_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.caption_generation_tasks AS tasks SET dispatched_at = now()
    FROM pending WHERE tasks.id = pending.id RETURNING tasks.id;
$$;

-- Return progress without transferring prompt snapshots or intermediate outputs.
CREATE FUNCTION public.get_caption_generation_job(p_job_id UUID, p_user_id UUID, p_client_id TEXT)
RETURNS JSONB LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('jobId', jobs.id, 'request', jobs.request, 'createdAt', jobs.created_at,
    'tasks', (SELECT jsonb_agg(jsonb_build_object(
      'taskId', tasks.id, 'imageId', tasks.image_id, 'humorFlavorId', tasks.humor_flavor_id,
      'status', tasks.status, 'completedSteps', jsonb_array_length(tasks.outputs),
      'totalSteps', jsonb_array_length(tasks.steps), 'attempts', tasks.attempts,
      'captionIds', tasks.caption_ids, 'error', tasks.error, 'updatedAt', tasks.updated_at
    ) ORDER BY tasks.created_at, tasks.id) FROM public.caption_generation_tasks tasks WHERE tasks.job_id = jobs.id))
  FROM public.caption_generation_jobs jobs WHERE jobs.id = p_job_id
    AND jobs.user_id IS NOT DISTINCT FROM p_user_id AND jobs.client_id IS NOT DISTINCT FROM p_client_id;
$$;

REVOKE ALL ON FUNCTION public.submit_caption_generation_job(UUID, TEXT, TEXT, JSONB, JSONB),
  public.claim_caption_generation_task(UUID),
  public.checkpoint_caption_generation_task(UUID, UUID, TEXT, TEXT[]),
  public.fail_caption_generation_task(UUID, UUID, TEXT, BOOLEAN),
  public.dispatch_caption_generation_tasks(UUID),
  public.get_caption_generation_job(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_caption_generation_job(UUID, TEXT, TEXT, JSONB, JSONB),
  public.claim_caption_generation_task(UUID),
  public.checkpoint_caption_generation_task(UUID, UUID, TEXT, TEXT[]),
  public.fail_caption_generation_task(UUID, UUID, TEXT, BOOLEAN),
  public.dispatch_caption_generation_tasks(UUID),
  public.get_caption_generation_job(UUID, UUID, TEXT) TO service_role;

COMMIT;
