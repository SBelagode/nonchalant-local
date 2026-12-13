-- Runs only in the disposable database created by test-quick-study-jobs-db.sh.
BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  actor UUID := '00000000-0000-4000-8000-000000000001';
  other_actor UUID := '00000000-0000-4000-8000-000000000002';
  import_id UUID := '00000000-0000-4000-8000-000000000110';
  failed_import UUID := '00000000-0000-4000-8000-000000000111';
  deleted_import UUID := '00000000-0000-4000-8000-000000000112';
  request JSONB := '{"rows":[{"key":"a"},{"key":"b"},{"key":"c"},{"key":"d"}]}';
  groups JSONB := '[
    {"sourceUrl":"https://external.example/a.jpg","sourceImageId":null,"rows":[
      {"key":"a","ordinal":0,"caption":"one","flavorId":7,"userId":null,"meta":{"source":"original"}},
      {"key":"b","ordinal":1,"caption":"two","flavorId":null,"userId":null,"meta":null}]},
    {"sourceUrl":"https://images.almostcrackd.ai/current.jpg","sourceImageId":null,"rows":[
      {"key":"c","ordinal":2,"caption":"three","flavorId":null,"userId":null,"meta":null}]},
    {"sourceUrl":"https://images.crackd.ai/opposite.jpg","sourceImageId":null,"rows":[
      {"key":"d","ordinal":3,"caption":"four","flavorId":null,"userId":null,"meta":null}]}]';
  saved JSONB; repeated JSONB; claim JSONB; report JSONB; result JSONB;
  task_id UUID; target_id UUID; caption_id UUID; lease UUID; opposite_task UUID;
  count_before INTEGER; initial_captions INTEGER; old_checked TIMESTAMPTZ;
BEGIN
  SELECT count(*) INTO initial_captions FROM public.captions;
  IF public.get_quick_study_import_job('00000000-0000-4000-8000-000000000010', actor)->>'status' <> 'partially_completed' THEN
    RAISE EXCEPTION 'Previously accepted imports must remain readable';
  END IF;
  IF has_function_privilege('authenticated', 'public.save_quick_study_import(uuid,uuid,jsonb,jsonb,text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.list_external_image_replacement_jobs(uuid,text,integer,integer,boolean)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.finish_external_image_replacement(uuid,uuid,text,text)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.save_quick_study_import(uuid,uuid,jsonb,jsonb,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Replacement RPC permissions are incorrect';
  END IF;
  saved := public.save_quick_study_import(import_id, actor, request, groups, 'images.almostcrackd.ai');
  IF saved->>'status' <> 'completed' OR saved->>'savedImmediately' <> 'true'
    OR (saved->>'replacementsPending')::INTEGER <> 2 OR jsonb_array_length(saved->'rows') <> 4 THEN
    RAISE EXCEPTION 'Captions must be ready before replacements run';
  END IF;
  IF EXISTS(SELECT FROM jsonb_array_elements(saved->'rows') r WHERE r->>'status' <> 'complete' OR r->>'captionId' IS NULL) THEN
    RAISE EXCEPTION 'Every saved caption must have its permanent ID immediately';
  END IF;
  IF saved->'rows'->0->>'imageId' <> saved->'rows'->1->>'imageId'
    OR saved->'rows'->0->>'previewUrl' <> 'https://external.example/a.jpg' THEN
    RAISE EXCEPTION 'Duplicate URLs must share one saved image with its original preview';
  END IF;
  SELECT id, target_image_id INTO task_id, target_id FROM public.quick_study_import_tasks
    WHERE job_id = import_id AND source_url = 'https://external.example/a.jpg';
  caption_id := (saved->'rows'->0->>'captionId')::UUID;
  IF EXISTS(SELECT FROM public.captions c WHERE c.id IN
    (SELECT (r->>'captionId')::UUID FROM jsonb_array_elements(saved->'rows') r)
    AND (c.is_public OR c.created_by_user_id <> actor OR c.modified_by_user_id <> actor)) THEN
    RAISE EXCEPTION 'Immediate captions must remain private and attributed';
  END IF;
  IF EXISTS(SELECT FROM public.images i JOIN public.quick_study_import_tasks t ON t.target_image_id = i.id
    WHERE t.job_id = import_id AND (i.is_public OR i.is_common_use OR i.profile_id <> actor OR i.created_by_user_id <> actor)) THEN
    RAISE EXCEPTION 'New immediate image rows must remain private and attributed';
  END IF;
  repeated := public.save_quick_study_import(import_id, actor, request, '[]', 'images.almostcrackd.ai');
  IF repeated->'rows' <> saved->'rows' OR (SELECT count(*) FROM public.captions) <> initial_captions + 4 THEN
    RAISE EXCEPTION 'Lost-response retries must reuse all saved IDs';
  END IF;
  BEGIN
    PERFORM public.save_quick_study_import(import_id, actor, '{"rows":[]}', '[]', 'images.almostcrackd.ai');
    RAISE EXCEPTION 'Changed import inputs must be rejected';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'Import ID already used with different inputs' THEN RAISE; END IF;
  END;
  IF public.get_quick_study_import_job(import_id, other_actor) IS NOT NULL THEN RAISE EXCEPTION 'Imports must remain owner scoped'; END IF;
  IF (SELECT count(*) FROM public.dispatch_quick_study_import_tasks(import_id)) <> 2
    OR (SELECT count(*) FROM public.dispatch_quick_study_import_tasks(import_id)) <> 0 THEN
    RAISE EXCEPTION 'Only external URLs should dispatch, once per reservation';
  END IF;
  claim := public.claim_quick_study_import_task(task_id); lease := (claim->'task'->>'lease_token')::UUID;
  IF public.finish_external_image_replacement(task_id, gen_random_uuid(), 'https://images.almostcrackd.ai/upload.jpg', 'images.almostcrackd.ai') THEN
    RAISE EXCEPTION 'A stale worker must not replace an image';
  END IF;
  BEGIN
    PERFORM public.finish_external_image_replacement(task_id, lease, 'https://images.crackd.ai/upload.jpg', 'images.crackd.ai');
    RAISE EXCEPTION 'Opposite environment must be rejected';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'Invalid replacement environment' THEN RAISE; END IF;
  END;
  UPDATE public.captions SET content = 'edited during replacement' WHERE id = caption_id;
  DELETE FROM public.captions WHERE id = (saved->'rows'->1->>'captionId')::UUID;
  IF NOT public.finish_external_image_replacement(task_id, lease, 'https://images.almostcrackd.ai/upload.jpg', 'images.almostcrackd.ai') THEN
    RAISE EXCEPTION 'Replacement completion must succeed';
  END IF;
  IF (SELECT url FROM public.images WHERE id = target_id) <> 'https://images.almostcrackd.ai/upload.jpg'
    OR (SELECT content FROM public.captions WHERE id = caption_id) <> 'edited during replacement'
    OR (SELECT count(*) FROM public.captions) <> initial_captions + 3
    OR (SELECT image_id FROM public.captions WHERE id = caption_id) <> target_id THEN
    RAISE EXCEPTION 'Replacement must preserve IDs, edits, and deletions';
  END IF;
  IF public.finish_external_image_replacement(task_id, lease, 'https://images.almostcrackd.ai/duplicate.jpg', 'images.almostcrackd.ai') THEN
    RAISE EXCEPTION 'Duplicate completion must do nothing';
  END IF;
  repeated := public.get_quick_study_import_job(import_id, actor);
  IF repeated->'rows'->0->>'caption' <> 'edited during replacement' OR jsonb_array_length(repeated->'rows') <> 3 THEN
    RAISE EXCEPTION 'Resuming must return saved edits and omit deleted captions';
  END IF;
  SELECT id INTO opposite_task FROM public.quick_study_import_tasks WHERE job_id = import_id AND source_url LIKE 'https://images.crackd.ai/%';
  claim := public.claim_quick_study_import_task(opposite_task);
  UPDATE public.images SET url = 'https://images.almostcrackd.ai/manually-changed.jpg' WHERE id = (claim->'task'->>'target_image_id')::UUID;
  PERFORM public.finish_external_image_replacement(opposite_task, (claim->'task'->>'lease_token')::UUID, NULL, 'images.almostcrackd.ai');
  IF (SELECT replacement_result FROM public.quick_study_import_tasks WHERE id = opposite_task) <> 'superseded' THEN
    RAISE EXCEPTION 'A newer image URL must not be overwritten';
  END IF;
  saved := public.save_quick_study_import(failed_import, actor, '{"rows":[{"key":"failure"}]}',
    '[{"sourceUrl":"https://external.example/fails.jpg","rows":[{"key":"failure","ordinal":0,"caption":"still saved","flavorId":null,"userId":null,"meta":null}]}]', 'images.almostcrackd.ai');
  SELECT id INTO task_id FROM public.quick_study_import_tasks WHERE job_id = failed_import;
  claim := public.claim_quick_study_import_task(task_id);
  PERFORM public.fail_quick_study_import_task(task_id, (claim->'task'->>'lease_token')::UUID, 'HTTP 503', true);
  IF (SELECT status FROM public.quick_study_import_tasks WHERE id = task_id) <> 'queued'
    OR (SELECT available_at FROM public.quick_study_import_tasks WHERE id = task_id) < now() + interval '15 seconds' THEN
    RAISE EXCEPTION 'Transient failures must retain durable backoff';
  END IF;
  UPDATE public.quick_study_import_tasks SET available_at = now(), attempts = 4 WHERE id = task_id;
  claim := public.claim_quick_study_import_task(task_id);
  PERFORM public.fail_quick_study_import_task(task_id, (claim->'task'->>'lease_token')::UUID, 'Image unavailable', true);
  repeated := public.get_quick_study_import_job(failed_import, actor);
  IF repeated->>'status' <> 'completed' OR repeated->'rows'->0->>'captionId' <> saved->'rows'->0->>'captionId'
    OR repeated->'rows'->0->>'previewUrl' <> 'https://external.example/fails.jpg' THEN
    RAISE EXCEPTION 'Failed replacements must not block saved captions';
  END IF;
  report := public.list_external_image_replacement_jobs(actor, 'failed');
  IF (report->>'failedAlertCount')::INTEGER <> 1 OR (report->>'filteredCount')::INTEGER <> 1
    OR report->'jobs'->0->>'id' <> task_id::TEXT THEN RAISE EXCEPTION 'Failed jobs must be observable'; END IF;
  IF public.retry_external_image_replacement_job(task_id, other_actor) IS NOT NULL
    OR public.acknowledge_external_image_replacement_failures(other_actor, clock_timestamp()) <> 0 THEN
    RAISE EXCEPTION 'Other users cannot retry or acknowledge an import';
  END IF;
  old_checked := (report->>'checkedAt')::TIMESTAMPTZ;
  IF public.acknowledge_external_image_replacement_failures(actor, old_checked) <> 1 THEN
    RAISE EXCEPTION 'The observed failure must be acknowledged';
  END IF;
  IF (public.list_external_image_replacement_jobs(actor)->>'failedAlertCount')::INTEGER <> 0 THEN
    RAISE EXCEPTION 'Dismissed alerts must stay dismissed';
  END IF;
  result := public.retry_external_image_replacement_job(task_id, actor);
  IF result->>'queued' <> 'true' OR result->>'importId' <> failed_import::TEXT
    OR public.retry_external_image_replacement_job(task_id, actor)->>'queued' <> 'false' THEN
    RAISE EXCEPTION 'Retry must queue once without recreating records';
  END IF;
  claim := public.claim_quick_study_import_task(task_id);
  PERFORM public.fail_quick_study_import_task(task_id, (claim->'task'->>'lease_token')::UUID, 'Failed again', false);
  IF (public.list_external_image_replacement_jobs(actor)->>'failedAlertCount')::INTEGER <> 1 THEN
    RAISE EXCEPTION 'A new failure after retry must alert again';
  END IF;
  UPDATE public.quick_study_import_tasks SET updated_at = old_checked + interval '1 second' WHERE id = task_id;
  IF public.acknowledge_external_image_replacement_failures(actor, old_checked) <> 0 THEN
    RAISE EXCEPTION 'Dismissing old alerts must not hide newer failures';
  END IF;
  PERFORM public.acknowledge_external_image_replacement_failures(actor, old_checked + interval '2 seconds');
  PERFORM public.retry_quick_study_import_job(failed_import, actor);
  IF EXISTS(SELECT FROM public.quick_study_import_tasks WHERE id = task_id AND failure_acknowledged_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Whole-import retry must reset alert acknowledgement too';
  END IF;
  saved := public.save_quick_study_import(deleted_import, actor, '{"rows":[{"key":"deleted"}]}',
    '[{"sourceUrl":"https://external.example/deleted.jpg","rows":[{"key":"deleted","ordinal":0,"caption":"delete this","flavorId":null,"userId":null,"meta":null}]}]', 'images.almostcrackd.ai');
  SELECT id, target_image_id INTO task_id, target_id FROM public.quick_study_import_tasks WHERE job_id = deleted_import;
  claim := public.claim_quick_study_import_task(task_id);
  DELETE FROM public.images WHERE id = target_id;
  PERFORM public.finish_external_image_replacement(task_id, (claim->'task'->>'lease_token')::UUID, NULL, 'images.almostcrackd.ai');
  IF (SELECT replacement_result FROM public.quick_study_import_tasks WHERE id = task_id) <> 'image_deleted'
    OR jsonb_array_length(public.get_quick_study_import_job(deleted_import, actor)->'rows') <> 0 THEN
    RAISE EXCEPTION 'Deleted images must not be resurrected';
  END IF;
  SELECT count(*) INTO count_before FROM public.captions;
  BEGIN
    PERFORM public.save_quick_study_import(gen_random_uuid(), actor, '{}',
      '[{"sourceUrl":"https://external.example/first.jpg","rows":[{"key":"atomic","ordinal":0,"caption":"must roll back"}]},
      {"sourceUrl":"https://external.example/missing.jpg","sourceImageId":"00000000-0000-4000-8000-000000009999","rows":[{"key":"missing","ordinal":1,"caption":"bad source"}]}]', 'images.almostcrackd.ai');
    RAISE EXCEPTION 'Missing source images must be rejected';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'Source image changed; import again' THEN RAISE; END IF;
  END;
  IF (SELECT count(*) FROM public.captions) <> count_before OR EXISTS(SELECT FROM public.images WHERE url = 'https://external.example/first.jpg') THEN
    RAISE EXCEPTION 'A failed import must roll back all images and captions';
  END IF;
  saved := public.save_quick_study_import(gen_random_uuid(), actor, '{}', jsonb_build_array(jsonb_build_object(
    'sourceUrl', 'https://external.example/signed.jpg?signature=' || (SELECT string_agg(md5(n::TEXT), '') FROM generate_series(1, 200) n),
    'rows', '[{"key":"long-url","ordinal":0,"caption":"long signed URL"}]'::JSONB
  )), 'images.almostcrackd.ai');
  IF length(saved->'rows'->0->>'previewUrl') < 6000 THEN RAISE EXCEPTION 'Long signed URLs must save intact'; END IF;
  RAISE NOTICE 'Immediate-save, replacement, retry, alert, ownership, and race invariants passed';
END;
$$;
ROLLBACK;
