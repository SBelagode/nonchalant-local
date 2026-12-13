-- Runs only in the disposable database created by test-quick-study-jobs-db.sh.
BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE
  actor UUID := '00000000-0000-4000-8000-000000000001';
  other_actor UUID := '00000000-0000-4000-8000-000000000002';
  host TEXT; original_url TEXT; uploaded_url TEXT; import_id UUID; repeat_id UUID;
  target_id UUID; task_id UUID; caption_id UUID; staging_image UUID; claim JSONB;
  saved JSONB; reused JSONB; again JSONB; report JSONB; image_before JSONB;
  images_before INTEGER; captions_before INTEGER;
  rows JSONB := '[{"key":"a","ordinal":0,"caption":"first caption","flavorId":7,"userId":null,"meta":{"source":"original"}},
    {"key":"b","ordinal":1,"caption":"second caption","flavorId":null,"userId":null,"meta":null}]';
  groups JSONB;
BEGIN
  ASSERT NOT has_function_privilege('authenticated', 'public.save_quick_study_import(uuid,uuid,jsonb,jsonb,text)', 'EXECUTE');
  ASSERT NOT has_function_privilege('anon', 'public.save_quick_study_import(uuid,uuid,jsonb,jsonb,text)', 'EXECUTE');
  ASSERT has_function_privilege('service_role', 'public.save_quick_study_import(uuid,uuid,jsonb,jsonb,text)', 'EXECUTE');

  -- Completed uploads from the earlier worker mode are reusable too.
  SELECT t.image_id INTO target_id FROM public.quick_study_import_tasks t
    WHERE t.job_id = '00000000-0000-4000-8000-000000000010' AND t.source_url = 'https://external.example/shared.jpg';
  SELECT count(*) INTO images_before FROM public.images;
  saved := public.save_quick_study_import(gen_random_uuid(), other_actor, '{}',
    jsonb_build_array(jsonb_build_object('sourceUrl', 'https://external.example/shared.jpg', 'rows', rows)),
    'images.almostcrackd.ai');
  ASSERT saved->'rows'->0->>'imageId' = target_id::TEXT, 'Legacy uploaded image record is reused';
  ASSERT (saved->>'replacementsPending')::INTEGER = 0;
  ASSERT (SELECT count(*) FROM public.images) = images_before;

  -- Both environments upload independently, even for the exact same source.
  -- Include a signed URL too long for a normal btree text index.
  original_url := 'https://external.example/reuse.jpg?signature=' ||
    (SELECT string_agg(md5(n::TEXT), '') FROM generate_series(1, 200) n);
  groups := jsonb_build_array(jsonb_build_object('sourceUrl', original_url, 'rows', rows));
  FOREACH host IN ARRAY ARRAY['images.almostcrackd.ai', 'images.crackd.ai'] LOOP
    import_id := gen_random_uuid();
    SELECT count(*) INTO images_before FROM public.images;
    saved := public.save_quick_study_import(import_id, actor, '{}', groups, host);
    ASSERT (saved->>'replacementsPending')::INTEGER = 1, 'Opposite-environment upload cannot be reused';
    ASSERT saved->'rows'->0->>'previewUrl' = original_url;
    ASSERT saved->'rows'->0->>'imageId' = saved->'rows'->1->>'imageId';
    ASSERT (SELECT count(*) FROM public.images) = images_before + 1;
    SELECT t.id, t.target_image_id INTO task_id, target_id FROM public.quick_study_import_tasks t WHERE t.job_id = import_id;
    IF host = 'images.almostcrackd.ai' THEN staging_image := target_id; END IF;
    claim := public.claim_quick_study_import_task(task_id);
    uploaded_url := 'https://' || host || '/original-upload.jpg';
    ASSERT public.finish_external_image_replacement(task_id, (claim->'task'->>'lease_token')::UUID, uploaded_url, host);
    SELECT to_jsonb(i) INTO image_before FROM public.images i WHERE i.id = target_id;
    caption_id := (saved->'rows'->0->>'captionId')::UUID;
    UPDATE public.captions SET content = 'edited original caption' WHERE id = caption_id;
    SELECT count(*) INTO images_before FROM public.images;
    SELECT count(*) INTO captions_before FROM public.captions;

    repeat_id := gen_random_uuid();
    reused := public.save_quick_study_import(repeat_id, other_actor, '{}', groups, host);
    ASSERT reused->>'savedImmediately' = 'true' AND (reused->>'replacementsPending')::INTEGER = 0;
    ASSERT jsonb_array_length(reused->'rows') = 2;
    ASSERT NOT EXISTS(SELECT FROM jsonb_array_elements(reused->'rows') r
      WHERE r->>'imageId' <> target_id::TEXT OR r->>'previewUrl' <> uploaded_url OR r->>'status' <> 'complete');
    ASSERT reused->'rows'->0->>'captionId' <> caption_id::TEXT, 'Reuse creates new caption IDs';
    ASSERT reused->'rows'->0->>'caption' = 'first caption', 'New input captions remain independent';
    ASSERT reused->'rows'->0->>'userId' = other_actor::TEXT, 'New captions retain requesting actor';
    ASSERT reused->'rows'->0->'meta' = '{"source":"original"}'::JSONB;
    ASSERT (SELECT count(*) FROM public.images) = images_before, 'No duplicate image record is inserted';
    ASSERT (SELECT count(*) FROM public.captions) = captions_before + 2;
    ASSERT (SELECT to_jsonb(i) FROM public.images i WHERE i.id = target_id) = image_before,
      'Reuse does not change image ownership, privacy, or audit fields';
    ASSERT (SELECT content FROM public.captions WHERE id = caption_id) = 'edited original caption';
    SELECT t.id INTO task_id FROM public.quick_study_import_tasks t WHERE t.job_id = repeat_id;
    ASSERT (SELECT t.source_url = original_url AND t.target_image_id = target_id AND t.image_id = target_id
      AND t.image_url = uploaded_url AND t.replacement_result = 'reused' AND t.status = 'completed' AND t.attempts = 0
      FROM public.quick_study_import_tasks t WHERE t.id = task_id), 'Reuse records its source and result without worker attempts';
    ASSERT (SELECT count(*) FROM public.dispatch_quick_study_import_tasks(repeat_id)) = 0, 'Reused images are never queued';
    ASSERT public.claim_quick_study_import_task(task_id) IS NULL;
    report := public.list_external_image_replacement_jobs(other_actor, 'completed', 0, 100, true);
    ASSERT EXISTS(SELECT FROM jsonb_array_elements(report->'jobs') j
      WHERE j->>'id' = task_id::TEXT AND j->>'replacement_result' = 'reused'), 'Reuse is observable';
    again := public.save_quick_study_import(repeat_id, other_actor, '{}', '[]', host);
    ASSERT again->'rows' = reused->'rows', 'A lost response retains new caption IDs and reused image ID';
    ASSERT (SELECT count(*) FROM public.captions) = captions_before + 2;
  END LOOP;

  reused := public.save_quick_study_import(gen_random_uuid(), actor, '{}', groups, 'images.almostcrackd.ai');
  ASSERT reused->'rows'->0->>'imageId' = staging_image::TEXT, 'Staging still finds its own upload after production completes';

  saved := public.save_quick_study_import(gen_random_uuid(), actor, '{}',
    jsonb_build_array(jsonb_build_object('sourceUrl', original_url || '&version=2', 'rows', rows)), 'images.almostcrackd.ai');
  ASSERT (saved->>'replacementsPending')::INTEGER = 1, 'Different query parameters are a different source';

  -- URL edits invalidate the old mapping, even if the new URL is hosted by us.
  UPDATE public.images SET url = 'https://images.almostcrackd.ai/manually-changed.jpg' WHERE id = staging_image;
  saved := public.save_quick_study_import(gen_random_uuid(), actor, '{}', groups, 'images.almostcrackd.ai');
  ASSERT (saved->>'replacementsPending')::INTEGER = 1 AND saved->'rows'->0->>'imageId' <> staging_image::TEXT,
    'Changed images must not be reused for their old source';
  DELETE FROM public.images WHERE id = staging_image;
  saved := public.save_quick_study_import(gen_random_uuid(), actor, '{}', groups, 'images.almostcrackd.ai');
  ASSERT (saved->>'replacementsPending')::INTEGER = 1 AND saved->'rows'->0->>'imageId' <> staging_image::TEXT,
    'Deleted images and pending uploads must not be reused or resurrected';

  -- A worker that skipped an edited URL has no proven upload for that source.
  import_id := gen_random_uuid();
  groups := jsonb_build_array(jsonb_build_object('sourceUrl', 'https://external.example/superseded.jpg', 'rows', rows));
  saved := public.save_quick_study_import(import_id, actor, '{}', groups, 'images.almostcrackd.ai');
  SELECT t.id, t.target_image_id INTO task_id, target_id FROM public.quick_study_import_tasks t WHERE t.job_id = import_id;
  claim := public.claim_quick_study_import_task(task_id);
  UPDATE public.images SET url = 'https://images.almostcrackd.ai/unrelated.jpg' WHERE id = target_id;
  ASSERT public.finish_external_image_replacement(task_id, (claim->'task'->>'lease_token')::UUID, NULL, 'images.almostcrackd.ai');
  saved := public.save_quick_study_import(gen_random_uuid(), actor, '{}', groups, 'images.almostcrackd.ai');
  ASSERT (saved->>'replacementsPending')::INTEGER = 1 AND saved->'rows'->0->>'imageId' <> target_id::TEXT,
    'Superseded replacements cannot supply a reusable image';

  RAISE NOTICE 'Image reuse, environment isolation, immutable captions, provenance, and deletion invariants passed';
END;
$$;
ROLLBACK;
