-- Durable Quick Study preparation. SQS contains only task IDs; committed database
-- tasks survive dispatch failures, duplicate messages, and terminated workers.
BEGIN;

CREATE TABLE public.quick_study_import_jobs (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE public.quick_study_import_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.quick_study_import_jobs(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  source_image_id UUID,
  target_image_id UUID NOT NULL DEFAULT gen_random_uuid(),
  rows JSONB NOT NULL CHECK (jsonb_typeof(rows) = 'array' AND jsonb_array_length(rows) > 0),
  image_id UUID REFERENCES public.images(id) ON DELETE SET NULL,
  image_url TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_token UUID,
  lease_expires_at TIMESTAMPTZ,
  available_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  dispatched_at TIMESTAMPTZ,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (job_id, source_url)
);
CREATE INDEX quick_study_import_tasks_pending_idx ON public.quick_study_import_tasks (available_at)
  WHERE status IN ('queued', 'running');
ALTER TABLE public.quick_study_import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.quick_study_import_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.quick_study_import_jobs, public.quick_study_import_tasks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.quick_study_import_jobs, public.quick_study_import_tasks TO service_role;

-- The authenticated API checks superadmin access and validates accessible image
-- references before calling this function with the verified actor ID.
CREATE FUNCTION public.submit_quick_study_import_job(
  p_job_id UUID, p_user_id UUID, p_request JSONB, p_tasks JSONB
) RETURNS UUID LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_existing public.quick_study_import_jobs;
  v_task JSONB;
  v_rows JSONB;
  v_count INTEGER;
BEGIN
  INSERT INTO public.quick_study_import_jobs (id, user_id, request)
    VALUES (p_job_id, p_user_id, p_request) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_existing FROM public.quick_study_import_jobs WHERE id = p_job_id;
    IF v_existing.user_id IS DISTINCT FROM p_user_id OR v_existing.request IS DISTINCT FROM p_request THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Import ID already used with different inputs';
    END IF;
    RETURN p_job_id;
  END IF;
  IF p_user_id IS NULL OR p_tasks IS NULL OR jsonb_typeof(p_tasks) <> 'array'
    OR jsonb_array_length(p_tasks) NOT BETWEEN 1 AND 2000 THEN
    RAISE EXCEPTION 'An import requires 1-2000 image tasks';
  END IF;
  SELECT sum(jsonb_array_length(value->'rows')) INTO v_count FROM jsonb_array_elements(p_tasks);
  IF v_count IS NULL OR v_count NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'An import requires 1-2000 captions'; END IF;
  FOR v_task IN SELECT value FROM jsonb_array_elements(p_tasks) LOOP
    SELECT jsonb_agg(value || jsonb_build_object('captionId', gen_random_uuid()) ORDER BY ordinality)
      INTO v_rows FROM jsonb_array_elements(v_task->'rows') WITH ORDINALITY;
    INSERT INTO public.quick_study_import_tasks (job_id, source_url, source_image_id, rows)
      VALUES (p_job_id, v_task->>'sourceUrl', (v_task->>'sourceImageId')::UUID, v_rows);
  END LOOP;
  RETURN p_job_id;
END;
$$;

CREATE FUNCTION public.claim_quick_study_import_task(p_task_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_task public.quick_study_import_tasks;
  v_job public.quick_study_import_jobs;
BEGIN
  SELECT * INTO v_task FROM public.quick_study_import_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND OR v_task.status IN ('completed', 'failed') OR v_task.available_at > now()
    OR (v_task.status = 'running' AND v_task.lease_expires_at > now()) THEN RETURN NULL; END IF;
  IF v_task.attempts >= 5 THEN
    UPDATE public.quick_study_import_tasks SET status = 'failed', lease_token = NULL,
      lease_expires_at = NULL, error = 'Image preparation exceeded its retry limit', updated_at = now()
      WHERE id = p_task_id;
    RETURN NULL;
  END IF;
  UPDATE public.quick_study_import_tasks SET status = 'running', attempts = attempts + 1,
    lease_token = gen_random_uuid(), lease_expires_at = now() + interval '13 minutes', updated_at = now()
    WHERE id = p_task_id RETURNING * INTO v_task;
  SELECT * INTO STRICT v_job FROM public.quick_study_import_jobs WHERE id = v_task.job_id;
  RETURN jsonb_build_object('task', to_jsonb(v_task), 'job', to_jsonb(v_job));
END;
$$;

-- Captions and task completion commit together. Fixed image IDs let retries reuse
-- a saved upload; leases prevent stale workers from inserting captions twice.
CREATE FUNCTION public.finish_quick_study_import_task(
  p_task_id UUID, p_lease_token UUID, p_image_id UUID, p_image_host TEXT
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_task public.quick_study_import_tasks;
  v_job public.quick_study_import_jobs;
  v_url TEXT;
  v_row JSONB;
  v_profile UUID;
  v_flavor BIGINT;
BEGIN
  SELECT * INTO v_task FROM public.quick_study_import_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND OR v_task.status <> 'running' OR v_task.lease_token IS DISTINCT FROM p_lease_token
    OR v_task.lease_expires_at <= now() THEN RETURN FALSE; END IF;
  IF p_image_host IS NULL OR p_image_host NOT IN ('images.almostcrackd.ai', 'images.crackd.ai') THEN
    RAISE EXCEPTION 'Invalid image host';
  END IF;
  IF p_image_id IS DISTINCT FROM v_task.target_image_id AND p_image_id IS DISTINCT FROM v_task.source_image_id THEN
    RAISE EXCEPTION 'Image does not belong to this import task';
  END IF;
  SELECT url INTO v_url FROM public.images WHERE id = p_image_id;
  IF v_url IS NULL OR left(v_url, length('https://' || p_image_host || '/')) <> 'https://' || p_image_host || '/' THEN
    RAISE EXCEPTION 'Image must be hosted in the current environment';
  END IF;
  SELECT * INTO STRICT v_job FROM public.quick_study_import_jobs WHERE id = v_task.job_id;
  FOR v_row IN SELECT value FROM jsonb_array_elements(v_task.rows) LOOP
    v_profile := (v_row->>'userId')::UUID;
    IF v_profile IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = v_profile) THEN
      v_profile := v_job.user_id;
    END IF;
    v_flavor := (v_row->>'flavorId')::BIGINT;
    IF v_flavor IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.humor_flavors WHERE id = v_flavor) THEN v_flavor := NULL; END IF;
    INSERT INTO public.captions (id, content, image_id, profile_id, humor_flavor_id, metadata,
      is_public, created_by_user_id, modified_by_user_id)
      VALUES ((v_row->>'captionId')::UUID, v_row->>'caption', p_image_id, v_profile, v_flavor,
        nullif(v_row->'meta', 'null'::JSONB), false, v_job.user_id, v_job.user_id);
  END LOOP;
  UPDATE public.quick_study_import_tasks SET image_id = p_image_id, image_url = v_url, status = 'completed',
    lease_token = NULL, lease_expires_at = NULL, error = NULL, updated_at = now() WHERE id = p_task_id;
  RETURN TRUE;
END;
$$;

CREATE FUNCTION public.fail_quick_study_import_task(
  p_task_id UUID, p_lease_token UUID, p_error TEXT, p_retryable BOOLEAN
) RETURNS VOID LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  UPDATE public.quick_study_import_tasks SET
    status = CASE WHEN p_retryable AND attempts < 5 THEN 'queued' ELSE 'failed' END,
    error = left(p_error, 500), available_at = now() + make_interval(secs => LEAST(300, 15 * power(2, attempts - 1))::INTEGER),
    lease_token = NULL, lease_expires_at = NULL, dispatched_at = NULL, updated_at = now()
    WHERE id = p_task_id AND status = 'running' AND lease_token = p_lease_token AND lease_expires_at > now();
END;
$$;
CREATE FUNCTION public.dispatch_quick_study_import_tasks(p_job_id UUID DEFAULT NULL)
RETURNS TABLE(task_id UUID) LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  WITH pending AS (
    SELECT id FROM public.quick_study_import_tasks
    WHERE (p_job_id IS NULL OR job_id = p_job_id)
      AND ((status = 'queued' AND available_at <= now()) OR (status = 'running' AND lease_expires_at <= now()))
      AND (dispatched_at IS NULL OR dispatched_at < now() - interval '2 minutes')
    ORDER BY dispatched_at NULLS FIRST, available_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
  )
  UPDATE public.quick_study_import_tasks tasks SET dispatched_at = now()
    FROM pending WHERE tasks.id = pending.id RETURNING tasks.id;
$$;
CREATE FUNCTION public.retry_quick_study_import_job(p_job_id UUID, p_user_id UUID)
RETURNS INTEGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_count INTEGER;
BEGIN
  PERFORM 1 FROM public.quick_study_import_jobs WHERE id = p_job_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Import job not found'; END IF;
  UPDATE public.quick_study_import_tasks SET status = 'queued', attempts = 0, error = NULL,
    lease_token = NULL, lease_expires_at = NULL, dispatched_at = NULL, available_at = now(), updated_at = now()
    WHERE job_id = p_job_id AND status = 'failed';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE FUNCTION public.get_quick_study_import_job(p_job_id UUID, p_user_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_job public.quick_study_import_jobs;
  v_total INTEGER;
  v_completed INTEGER;
  v_failed INTEGER;
  v_running BOOLEAN;
  v_status TEXT;
  v_rows JSONB;
BEGIN
  SELECT * INTO v_job FROM public.quick_study_import_jobs WHERE id = p_job_id AND user_id = p_user_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT count(*), count(*) FILTER (WHERE status = 'completed'), count(*) FILTER (WHERE status = 'failed'),
    coalesce(bool_or(status = 'running' OR attempts > 0), false)
    INTO v_total, v_completed, v_failed, v_running FROM public.quick_study_import_tasks WHERE job_id = p_job_id;
  v_status := CASE WHEN v_completed + v_failed = v_total THEN
    CASE WHEN v_failed = 0 THEN 'completed' WHEN v_completed = 0 THEN 'failed' ELSE 'partially_completed' END
    WHEN v_running THEN 'running' ELSE 'queued' END;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'key', r.value->>'key', 'caption', coalesce(c.content, r.value->>'caption'),
    'imageId', CASE WHEN t.status = 'completed' THEN t.image_id ELSE t.source_image_id END,
    'imageUrl', t.source_url, 'previewUrl', coalesce(t.image_url, t.source_url),
    'pendingUrl', CASE WHEN t.status = 'completed' THEN NULL ELSE t.source_url END,
    'captionId', CASE WHEN t.status = 'completed' THEN c.id ELSE NULL END,
    'flavorId', CASE WHEN t.status = 'completed' THEN c.humor_flavor_id ELSE (r.value->>'flavorId')::BIGINT END,
    'userId', CASE WHEN t.status = 'completed' THEN c.profile_id ELSE (r.value->>'userId')::UUID END,
    'meta', coalesce(c.metadata, nullif(r.value->'meta', 'null'::JSONB)),
    'status', CASE WHEN t.status = 'completed' THEN 'complete' WHEN t.status = 'failed' THEN 'error' ELSE 'generating' END,
    'message', CASE WHEN t.status = 'failed' THEN t.error ELSE NULL END
  ) ORDER BY (r.value->>'ordinal')::INTEGER), '[]'::JSONB) INTO v_rows
  FROM public.quick_study_import_tasks t CROSS JOIN LATERAL jsonb_array_elements(t.rows) r(value)
  LEFT JOIN public.captions c ON c.id = (r.value->>'captionId')::UUID
  WHERE t.job_id = p_job_id AND (t.status <> 'completed' OR c.id IS NOT NULL);
  RETURN jsonb_build_object('jobId', v_job.id, 'createdAt', v_job.created_at, 'status', v_status,
    'progress', jsonb_build_object('total', v_total, 'completed', v_completed, 'failed', v_failed), 'rows', v_rows);
END;
$$;

REVOKE ALL ON FUNCTION public.submit_quick_study_import_job(UUID, UUID, JSONB, JSONB),
  public.get_quick_study_import_job(UUID, UUID), public.retry_quick_study_import_job(UUID, UUID),
  public.claim_quick_study_import_task(UUID), public.finish_quick_study_import_task(UUID, UUID, UUID, TEXT),
  public.fail_quick_study_import_task(UUID, UUID, TEXT, BOOLEAN), public.dispatch_quick_study_import_tasks(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_quick_study_import_job(UUID, UUID, JSONB, JSONB),
  public.get_quick_study_import_job(UUID, UUID), public.retry_quick_study_import_job(UUID, UUID),
  public.claim_quick_study_import_task(UUID), public.finish_quick_study_import_task(UUID, UUID, UUID, TEXT),
  public.fail_quick_study_import_task(UUID, UUID, TEXT, BOOLEAN), public.dispatch_quick_study_import_tasks(UUID)
  TO service_role;
COMMIT;
