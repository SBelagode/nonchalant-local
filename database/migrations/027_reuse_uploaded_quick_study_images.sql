-- Resolve known external URLs to their previously uploaded image record while
-- saving the import. No new image or SQS work is needed for a successful match.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '60s';

-- Hash long signed URLs for the index, then compare the full URL in the lookup.
CREATE INDEX quick_study_import_tasks_reusable_source_idx
  ON public.quick_study_import_tasks (md5(source_url), updated_at DESC, id DESC)
  WHERE status = 'completed' AND image_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.save_quick_study_import(
  p_job_id UUID, p_user_id UUID, p_request JSONB, p_tasks JSONB, p_image_host TEXT
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_existing public.quick_study_import_jobs; v_task JSONB; v_row JSONB; v_rows JSONB;
  v_count INTEGER; v_image_id UUID; v_source_url TEXT; v_existing_url TEXT;
  v_profile UUID; v_flavor BIGINT; v_hosted BOOLEAN; v_reused BOOLEAN;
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
    v_reused := false;
    IF v_image_id IS NULL THEN
      -- Existing selected image IDs retain their identity. Pasted URLs may
      -- reuse a completed upload from any earlier import in this environment.
      -- Lock the image so deletion/URL edits cannot race the caption inserts.
      SELECT i.id, i.url INTO v_image_id, v_existing_url
      FROM public.quick_study_import_tasks t
      JOIN public.quick_study_import_jobs j ON j.id = t.job_id
      JOIN public.images i ON i.id = t.image_id
      WHERE t.status = 'completed' AND t.image_id IS NOT NULL
        AND md5(t.source_url) = md5(v_source_url) AND t.source_url = v_source_url
        AND (j.save_mode = 'worker' OR t.replacement_result IN ('replaced', 'reused', 'already_hosted'))
        AND (j.image_host = p_image_host OR j.save_mode = 'worker')
        AND i.url = t.image_url
        AND left(i.url, length('https://' || p_image_host || '/')) = 'https://' || p_image_host || '/'
      ORDER BY t.updated_at DESC, t.id DESC LIMIT 1 FOR SHARE OF i;
      v_reused := FOUND;
      IF NOT v_reused THEN
        v_image_id := gen_random_uuid();
        v_existing_url := v_source_url;
        INSERT INTO public.images(id, url, profile_id, is_public, is_common_use, created_by_user_id, modified_by_user_id)
          VALUES(v_image_id, v_source_url, p_user_id, false, false, p_user_id, p_user_id);
      END IF;
    ELSE
      SELECT url INTO v_existing_url FROM public.images WHERE id = v_image_id FOR SHARE;
      IF NOT FOUND OR trim(v_existing_url) IS DISTINCT FROM v_source_url THEN
        RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'Source image changed; import again';
      END IF;
    END IF;
    v_hosted := left(v_existing_url, length('https://' || p_image_host || '/')) = 'https://' || p_image_host || '/';
    SELECT jsonb_agg(value || jsonb_build_object('captionId', gen_random_uuid()) ORDER BY ordinality)
      INTO v_rows FROM jsonb_array_elements(v_task->'rows') WITH ORDINALITY;
    INSERT INTO public.quick_study_import_tasks(job_id, source_url, source_image_id, target_image_id,
      rows, image_id, image_url, status, replacement_result)
      VALUES(p_job_id, v_source_url, (v_task->>'sourceImageId')::UUID, v_image_id,
        v_rows, v_image_id, v_existing_url, CASE WHEN v_hosted THEN 'completed' ELSE 'queued' END,
        CASE WHEN v_reused THEN 'reused' WHEN v_hosted THEN 'already_hosted' ELSE NULL END);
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

-- This runs only behind the authenticated, superadmin-only API. Browser clients
-- continue using their user JWT and cannot invoke worker RPCs directly.
REVOKE ALL ON FUNCTION public.save_quick_study_import(UUID,UUID,JSONB,JSONB,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_quick_study_import(UUID,UUID,JSONB,JSONB,TEXT) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
