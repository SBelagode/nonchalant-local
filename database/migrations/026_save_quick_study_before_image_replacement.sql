-- Save imports atomically before replacing external image URLs. Preserve the
-- original worker mode so jobs accepted by older API deployments can drain.
BEGIN;
ALTER TABLE public.quick_study_import_jobs ADD COLUMN save_mode TEXT NOT NULL DEFAULT 'worker'
  CHECK (save_mode IN ('worker', 'immediate'));
ALTER TABLE public.quick_study_import_jobs ADD COLUMN image_host TEXT
  CHECK (image_host IN ('images.almostcrackd.ai', 'images.crackd.ai'));
ALTER TABLE public.quick_study_import_tasks ADD COLUMN replacement_result TEXT;
ALTER TABLE public.quick_study_import_tasks ADD COLUMN failure_acknowledged_at TIMESTAMPTZ;
-- Signed source URLs can exceed PostgreSQL's btree entry size limit.
ALTER TABLE public.quick_study_import_tasks DROP CONSTRAINT quick_study_import_tasks_job_id_source_url_key;
CREATE UNIQUE INDEX quick_study_import_tasks_source_hash_idx ON public.quick_study_import_tasks (job_id, md5(source_url));
CREATE INDEX quick_study_import_tasks_failed_alerts_idx ON public.quick_study_import_tasks (job_id, updated_at)
  WHERE status = 'failed' AND failure_acknowledged_at IS NULL;
CREATE INDEX quick_study_import_jobs_user_id_idx ON public.quick_study_import_jobs(user_id);

ALTER FUNCTION public.get_quick_study_import_job(UUID, UUID) RENAME TO get_legacy_quick_study_import_job;
CREATE FUNCTION public.get_quick_study_import_job(p_job_id UUID, p_user_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_job public.quick_study_import_jobs; v_rows JSONB; v_pending INTEGER;
BEGIN
  SELECT * INTO v_job FROM public.quick_study_import_jobs WHERE id = p_job_id AND user_id = p_user_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF v_job.save_mode = 'worker' THEN RETURN public.get_legacy_quick_study_import_job(p_job_id, p_user_id); END IF;
  SELECT count(*) INTO v_pending FROM public.quick_study_import_tasks
    WHERE job_id = p_job_id AND status IN ('queued', 'running');
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'key', r.value->>'key', 'caption', c.content, 'imageId', c.image_id,
    'imageUrl', i.url, 'previewUrl', i.url, 'pendingUrl', NULL, 'captionId', c.id,
    'flavorId', c.humor_flavor_id, 'userId', c.profile_id, 'meta', c.metadata,
    'status', 'complete', 'message', NULL
  ) ORDER BY (r.value->>'ordinal')::INTEGER), '[]'::JSONB) INTO v_rows
  FROM public.quick_study_import_tasks t CROSS JOIN LATERAL jsonb_array_elements(t.rows) r(value)
  JOIN public.captions c ON c.id = (r.value->>'captionId')::UUID
  JOIN public.images i ON i.id = c.image_id WHERE t.job_id = p_job_id;
  RETURN jsonb_build_object('jobId', v_job.id, 'createdAt', v_job.created_at,
    'status', 'completed', 'savedImmediately', true, 'replacementsPending', v_pending,
    'progress', jsonb_build_object('total', jsonb_array_length(v_rows),
      'completed', jsonb_array_length(v_rows), 'failed', 0), 'rows', v_rows);
END;
$$;

CREATE FUNCTION public.save_quick_study_import(
  p_job_id UUID, p_user_id UUID, p_request JSONB, p_tasks JSONB, p_image_host TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_existing public.quick_study_import_jobs; v_task JSONB; v_row JSONB; v_rows JSONB;
  v_count INTEGER; v_image_id UUID; v_source_url TEXT; v_existing_url TEXT;
  v_profile UUID; v_flavor BIGINT; v_hosted BOOLEAN;
BEGIN
  IF p_image_host IS NULL OR p_image_host NOT IN ('images.almostcrackd.ai', 'images.crackd.ai') THEN
    RAISE EXCEPTION 'Invalid image host';
  END IF;
  INSERT INTO public.quick_study_import_jobs(id, user_id, request, save_mode, image_host)
    VALUES(p_job_id, p_user_id, p_request, 'immediate', p_image_host) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO v_existing FROM public.quick_study_import_jobs WHERE id = p_job_id;
    IF v_existing.user_id IS DISTINCT FROM p_user_id OR v_existing.request IS DISTINCT FROM p_request THEN
      RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Import ID already used with different inputs';
    END IF;
    RETURN public.get_quick_study_import_job(p_job_id, p_user_id);
  END IF;
  IF p_user_id IS NULL OR p_tasks IS NULL OR jsonb_typeof(p_tasks) <> 'array'
    OR jsonb_array_length(p_tasks) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'An import requires 1-2000 image groups'; END IF;
  SELECT sum(jsonb_array_length(value->'rows')) INTO v_count FROM jsonb_array_elements(p_tasks);
  IF v_count IS NULL OR v_count NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'An import requires 1-2000 captions'; END IF;
  FOR v_task IN SELECT value FROM jsonb_array_elements(p_tasks) LOOP
    v_source_url := v_task->>'sourceUrl';
    IF v_source_url IS NULL OR v_source_url !~ '^https?://' THEN RAISE EXCEPTION 'Invalid source image URL'; END IF;
    v_image_id := (v_task->>'sourceImageId')::UUID;
    IF v_image_id IS NULL THEN
      v_image_id := gen_random_uuid();
      INSERT INTO public.images(id, url, profile_id, is_public, is_common_use, created_by_user_id, modified_by_user_id)
        VALUES(v_image_id, v_source_url, p_user_id, false, false, p_user_id, p_user_id);
    ELSE
      SELECT url INTO v_existing_url FROM public.images WHERE id = v_image_id FOR SHARE;
      IF NOT FOUND OR trim(v_existing_url) IS DISTINCT FROM v_source_url THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Source image changed; import again';
      END IF;
    END IF;
    v_hosted := left(v_source_url, length('https://' || p_image_host || '/')) = 'https://' || p_image_host || '/';
    SELECT jsonb_agg(value || jsonb_build_object('captionId', gen_random_uuid()) ORDER BY ordinality)
      INTO v_rows FROM jsonb_array_elements(v_task->'rows') WITH ORDINALITY;
    INSERT INTO public.quick_study_import_tasks(job_id, source_url, source_image_id, target_image_id,
      rows, image_id, image_url, status, replacement_result)
      VALUES(p_job_id, v_source_url, (v_task->>'sourceImageId')::UUID, v_image_id,
        v_rows, v_image_id, v_source_url, CASE WHEN v_hosted THEN 'completed' ELSE 'queued' END,
        CASE WHEN v_hosted THEN 'already_hosted' ELSE NULL END);
    FOR v_row IN SELECT value FROM jsonb_array_elements(v_rows) LOOP
      v_profile := (v_row->>'userId')::UUID;
      IF v_profile IS NULL OR NOT EXISTS(SELECT FROM public.profiles WHERE id = v_profile) THEN v_profile := p_user_id; END IF;
      v_flavor := (v_row->>'flavorId')::BIGINT;
      IF v_flavor IS NOT NULL AND NOT EXISTS(SELECT FROM public.humor_flavors WHERE id = v_flavor) THEN v_flavor := NULL; END IF;
      INSERT INTO public.captions(id, content, image_id, profile_id, humor_flavor_id, metadata,
        is_public, created_by_user_id, modified_by_user_id)
        VALUES((v_row->>'captionId')::UUID, v_row->>'caption', v_image_id, v_profile, v_flavor,
          nullif(v_row->'meta', 'null'::JSONB), false, p_user_id, p_user_id);
    END LOOP;
  END LOOP;
  RETURN public.get_quick_study_import_job(p_job_id, p_user_id);
END;
$$;

CREATE FUNCTION public.finish_external_image_replacement(
  p_task_id UUID, p_lease_token UUID, p_image_url TEXT, p_image_host TEXT
) RETURNS BOOLEAN LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_task public.quick_study_import_tasks; v_job public.quick_study_import_jobs;
  v_url TEXT; v_result TEXT;
BEGIN
  SELECT * INTO v_task FROM public.quick_study_import_tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND OR v_task.status <> 'running' OR v_task.lease_token IS DISTINCT FROM p_lease_token
    OR v_task.lease_expires_at <= now() THEN RETURN FALSE; END IF;
  SELECT * INTO STRICT v_job FROM public.quick_study_import_jobs WHERE id = v_task.job_id;
  IF v_job.save_mode <> 'immediate' OR p_image_host IS NULL OR p_image_host IS DISTINCT FROM v_job.image_host THEN
    RAISE EXCEPTION 'Invalid replacement environment';
  END IF;
  SELECT url INTO v_url FROM public.images WHERE id = v_task.target_image_id FOR UPDATE;
  IF NOT FOUND THEN v_result := 'image_deleted';
  ELSIF trim(v_url) IS DISTINCT FROM v_task.source_url THEN v_result := 'superseded';
  ELSE
    IF p_image_url IS NULL OR left(p_image_url, length('https://' || p_image_host || '/')) <> 'https://' || p_image_host || '/' THEN
      RAISE EXCEPTION 'Replacement must be hosted in the current environment';
    END IF;
    UPDATE public.images SET url = p_image_url, modified_by_user_id = v_job.user_id,
      modified_datetime_utc = timezone('UTC', now()) WHERE id = v_task.target_image_id;
    v_url := p_image_url; v_result := 'replaced';
  END IF;
  UPDATE public.quick_study_import_tasks SET status = 'completed', image_url = v_url,
    replacement_result = v_result, lease_token = NULL, lease_expires_at = NULL, error = NULL,
    failure_acknowledged_at = NULL, updated_at = now() WHERE id = p_task_id;
  RETURN TRUE;
END;
$$;

CREATE FUNCTION public.list_external_image_replacement_jobs(
  p_user_id UUID, p_status TEXT DEFAULT NULL, p_offset INTEGER DEFAULT 0, p_limit INTEGER DEFAULT 25,
  p_mine BOOLEAN DEFAULT false
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_jobs JSONB; v_counts JSONB; v_count INTEGER; v_alerts INTEGER; v_checked TIMESTAMPTZ := clock_timestamp();
BEGIN
  IF p_user_id IS NULL OR p_offset < 0 OR p_limit NOT BETWEEN 1 AND 100 OR
    (p_status IS NOT NULL AND p_status NOT IN ('queued', 'running', 'completed', 'failed')) THEN RAISE EXCEPTION 'Invalid job filters'; END IF;
  SELECT jsonb_build_object('total', count(*), 'queued', count(*) FILTER(WHERE t.status = 'queued'),
    'running', count(*) FILTER(WHERE t.status = 'running'), 'completed', count(*) FILTER(WHERE t.status = 'completed'),
    'failed', count(*) FILTER(WHERE t.status = 'failed')) INTO v_counts
  FROM public.quick_study_import_tasks t JOIN public.quick_study_import_jobs j ON j.id = t.job_id
  WHERE j.save_mode = 'immediate' AND (t.replacement_result IS DISTINCT FROM 'already_hosted') AND (NOT p_mine OR j.user_id = p_user_id);
  SELECT count(*) INTO v_count FROM public.quick_study_import_tasks t JOIN public.quick_study_import_jobs j ON j.id = t.job_id
  WHERE j.save_mode = 'immediate' AND t.replacement_result IS DISTINCT FROM 'already_hosted'
    AND (NOT p_mine OR j.user_id = p_user_id) AND (p_status IS NULL OR t.status = p_status);
  SELECT coalesce(jsonb_agg(row_to_json(q)), '[]'::JSONB) INTO v_jobs FROM (
    SELECT t.id, t.job_id AS import_id, j.user_id, t.target_image_id AS image_id,
      t.source_url, i.url AS image_url, t.status, t.attempts, t.error, t.replacement_result,
      t.created_at, t.updated_at, t.available_at, t.lease_expires_at, t.dispatched_at,
      (j.user_id = p_user_id) AS can_retry
    FROM public.quick_study_import_tasks t JOIN public.quick_study_import_jobs j ON j.id = t.job_id
    LEFT JOIN public.images i ON i.id = t.target_image_id
    WHERE j.save_mode = 'immediate' AND t.replacement_result IS DISTINCT FROM 'already_hosted'
      AND (NOT p_mine OR j.user_id = p_user_id) AND (p_status IS NULL OR t.status = p_status)
    ORDER BY t.created_at DESC, t.id DESC LIMIT p_limit OFFSET p_offset
  ) q;
  SELECT count(*) INTO v_alerts FROM public.quick_study_import_tasks t JOIN public.quick_study_import_jobs j ON j.id = t.job_id
    WHERE j.save_mode = 'immediate' AND j.user_id = p_user_id AND t.status = 'failed' AND t.failure_acknowledged_at IS NULL;
  RETURN jsonb_build_object('jobs', v_jobs, 'counts', v_counts, 'filteredCount', v_count,
    'failedAlertCount', v_alerts, 'checkedAt', v_checked);
END;
$$;

CREATE FUNCTION public.retry_external_image_replacement_job(p_task_id UUID, p_user_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_import_id UUID; v_queued BOOLEAN;
BEGIN
  SELECT t.job_id INTO v_import_id FROM public.quick_study_import_tasks t JOIN public.quick_study_import_jobs j ON j.id = t.job_id
    WHERE t.id = p_task_id AND j.user_id = p_user_id AND j.save_mode = 'immediate' FOR UPDATE OF t;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.quick_study_import_tasks SET status = 'queued', attempts = 0, error = NULL,
    replacement_result = NULL, failure_acknowledged_at = NULL, lease_token = NULL,
    lease_expires_at = NULL, dispatched_at = NULL, available_at = now(), updated_at = now()
    WHERE id = p_task_id AND status = 'failed';
  v_queued := FOUND;
  RETURN jsonb_build_object('jobId', p_task_id, 'importId', v_import_id, 'queued', v_queued);
END;
$$;

CREATE FUNCTION public.acknowledge_external_image_replacement_failures(p_user_id UUID, p_before TIMESTAMPTZ)
RETURNS INTEGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_count INTEGER;
BEGIN
  UPDATE public.quick_study_import_tasks t SET failure_acknowledged_at = now()
    FROM public.quick_study_import_jobs j WHERE j.id = t.job_id AND j.user_id = p_user_id
      AND j.save_mode = 'immediate' AND t.status = 'failed' AND t.failure_acknowledged_at IS NULL
      AND t.updated_at <= LEAST(p_before, clock_timestamp());
  GET DIAGNOSTICS v_count = ROW_COUNT; RETURN v_count;
END;
$$;

-- Keep the legacy whole-import retry endpoint compatible with immediate saves.
CREATE OR REPLACE FUNCTION public.retry_quick_study_import_job(p_job_id UUID, p_user_id UUID)
RETURNS INTEGER LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE v_count INTEGER;
BEGIN
  PERFORM 1 FROM public.quick_study_import_jobs WHERE id = p_job_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Import job not found'; END IF;
  UPDATE public.quick_study_import_tasks SET status = 'queued', attempts = 0, error = NULL,
    replacement_result = NULL, failure_acknowledged_at = NULL, lease_token = NULL,
    lease_expires_at = NULL, dispatched_at = NULL, available_at = now(), updated_at = now()
    WHERE job_id = p_job_id AND status = 'failed';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.get_quick_study_import_job(UUID,UUID),
  public.save_quick_study_import(UUID,UUID,JSONB,JSONB,TEXT),
  public.finish_external_image_replacement(UUID,UUID,TEXT,TEXT),
  public.list_external_image_replacement_jobs(UUID,TEXT,INTEGER,INTEGER,BOOLEAN),
  public.retry_external_image_replacement_job(UUID,UUID),
  public.acknowledge_external_image_replacement_failures(UUID,TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_quick_study_import_job(UUID,UUID),
  public.save_quick_study_import(UUID,UUID,JSONB,JSONB,TEXT),
  public.finish_external_image_replacement(UUID,UUID,TEXT,TEXT),
  public.list_external_image_replacement_jobs(UUID,TEXT,INTEGER,INTEGER,BOOLEAN),
  public.retry_external_image_replacement_job(UUID,UUID),
  public.acknowledge_external_image_replacement_failures(UUID,TIMESTAMPTZ) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
