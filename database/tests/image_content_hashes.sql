BEGIN;
SET LOCAL ROLE service_role;
DO $$
DECLARE v_claim JSONB; v_busy JSONB; v_asset UUID; v_token UUID; v_new_token UUID;
  v_hash TEXT := repeat('a', 64); v_stored TEXT := repeat('b', 64);
  v_host TEXT := 'images.almostcrackd.ai'; v_url TEXT;
  v_user UUID := '00000000-0000-4000-8000-000000000001';
  v_other UUID := '00000000-0000-4000-8000-000000000002';
  v_id UUID := gen_random_uuid(); v_other_id UUID := gen_random_uuid();
  v_alias UUID; v_job UUID := gen_random_uuid(); v_saved JSONB; v_task UUID; v_target UUID;
  v_caption UUID; v_worker_claim JSONB;
BEGIN
  v_claim := public.claim_image_content_upload(v_host, v_hash);
  IF v_claim->>'status' <> 'claimed' THEN RAISE EXCEPTION 'New bytes must claim an upload'; END IF;
  v_asset := (v_claim->'asset'->>'id')::UUID;
  v_token := (v_claim->'asset'->>'lease_token')::UUID;
  v_busy := public.claim_image_content_upload(v_host, v_hash);
  IF v_busy->>'status' <> 'busy' THEN RAISE EXCEPTION 'Concurrent claimant must not upload'; END IF;
  IF public.finish_image_content_upload(v_asset, gen_random_uuid(), 'sha256/one.jpg', v_stored)
    THEN RAISE EXCEPTION 'Wrong lease must not publish'; END IF;
  UPDATE public.image_content_assets SET lease_expires_at = now() - interval '1 second' WHERE id = v_asset;
  v_claim := public.claim_image_content_upload(v_host, v_hash);
  v_new_token := (v_claim->'asset'->>'lease_token')::UUID;
  IF v_new_token = v_token OR v_claim->>'status' <> 'claimed' THEN RAISE EXCEPTION 'Expired lease must recover'; END IF;
  IF public.finish_image_content_upload(v_asset, v_token, 'sha256/old.jpg', v_stored)
    THEN RAISE EXCEPTION 'Stale worker must not publish'; END IF;
  PERFORM public.release_image_content_upload(v_asset, v_token);
  IF (SELECT lease_token FROM public.image_content_assets WHERE id = v_asset) <> v_new_token
    THEN RAISE EXCEPTION 'Stale worker must not release a new lease'; END IF;
  IF NOT public.finish_image_content_upload(v_asset, v_new_token, 'sha256/one.jpg', v_stored)
    THEN RAISE EXCEPTION 'Current worker must publish'; END IF;
  IF public.claim_image_content_upload(v_host, v_hash)->>'status' <> 'ready'
    OR public.claim_image_content_upload(v_host, v_stored)->>'status' <> 'ready'
    THEN RAISE EXCEPTION 'Incoming and stored bytes must both reuse'; END IF;
  IF public.claim_image_content_upload('images.crackd.ai', v_hash)->>'status' <> 'claimed'
    THEN RAISE EXCEPTION 'Production must never reuse staging assets'; END IF;

  v_url := 'https://' || v_host || '/sha256/one.jpg';
  INSERT INTO public.images(id, url, profile_id, is_common_use, is_public)
    VALUES(v_id, v_url, v_user, false, false), (v_other_id, v_url, v_other, false, false);
  IF (SELECT count(*) FROM public.image_content_hashes WHERE asset_id = v_asset) <> 2
    THEN RAISE EXCEPTION 'Shared asset must retain both image IDs'; END IF;
  IF public.find_image_content_duplicate(v_host, v_hash, v_user, NULL, false)->>'id' <> v_id::TEXT
    THEN RAISE EXCEPTION 'Private duplicate must retain ownership'; END IF;
  IF public.find_image_content_duplicate(v_host, v_stored, v_other, NULL, false)->>'id' <> v_other_id::TEXT
    THEN RAISE EXCEPTION 'Stored hash must match the authorized image'; END IF;
  IF public.find_image_content_duplicate(v_host, v_hash, NULL, 'machine', false) IS NOT NULL
    OR public.find_image_content_duplicate(v_host, v_hash, v_user, NULL, true) IS NOT NULL
    OR public.find_image_content_duplicate('images.crackd.ai', v_hash, v_user, NULL, false) IS NOT NULL
    THEN RAISE EXCEPTION 'Cross-actor, visibility, and environment matches must be excluded'; END IF;

  UPDATE public.images SET url = 'https://external.example/changed.jpg' WHERE id = v_id;
  IF EXISTS(SELECT 1 FROM public.image_content_hashes WHERE image_id = v_id)
    OR public.find_image_content_duplicate(v_host, v_hash, v_user, NULL, false) IS NOT NULL
    THEN RAISE EXCEPTION 'Changing a URL must invalidate its fingerprint'; END IF;
  UPDATE public.images SET url = v_url, is_common_use = true, is_public = true WHERE id = v_id;
  IF public.find_image_content_duplicate(v_host, v_hash, v_other, NULL, true)->>'id' <> v_id::TEXT
    THEN RAISE EXCEPTION 'Public common-use images can be reused without changing their flags'; END IF;
  DELETE FROM public.images WHERE id = v_other_id;
  IF EXISTS(SELECT 1 FROM public.image_content_hashes WHERE image_id = v_other_id)
    THEN RAISE EXCEPTION 'Deleting an image must cascade its fingerprint'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.image_content_assets WHERE id = v_asset)
    THEN RAISE EXCEPTION 'Deleting one image must not delete a shared asset'; END IF;
  INSERT INTO public.images(id, url, created_by_client_id, is_common_use, is_public)
    VALUES(v_other_id, v_url, 'machine', false, false);
  IF public.find_image_content_duplicate(v_host, v_hash, NULL, 'machine', false)->>'id' <> v_other_id::TEXT
    THEN RAISE EXCEPTION 'Machine ownership must be retained'; END IF;

  v_claim := public.claim_image_content_upload(v_host, repeat('c', 64));
  v_alias := (v_claim->'asset'->>'id')::UUID;
  PERFORM public.finish_image_content_upload(v_alias, (v_claim->'asset'->>'lease_token')::UUID,
    'sha256/one.jpg', v_stored);
  IF public.find_image_content_duplicate(v_host, repeat('c', 64), v_user, NULL, true)->>'id' <> v_id::TEXT
    THEN RAISE EXCEPTION 'Raw hash aliases must match the same stored content'; END IF;

  v_saved := public.save_quick_study_import(v_job, v_user, '{"rows":[{"key":"hash"}]}',
    '[{"sourceUrl":"https://different.example/image.jpg","sourceImageId":null,"rows":[{"key":"hash","ordinal":0,"caption":"before","flavorId":null,"userId":null,"meta":null}]}]', v_host);
  v_target := (v_saved->'rows'->0->>'imageId')::UUID;
  v_caption := (v_saved->'rows'->0->>'captionId')::UUID;
  SELECT id INTO v_task FROM public.quick_study_import_tasks WHERE job_id = v_job;
  v_worker_claim := public.claim_quick_study_import_task(v_task);
  UPDATE public.captions SET content = 'edited while upload runs' WHERE id = v_caption;
  IF NOT public.finish_external_image_replacement(v_task,
    (v_worker_claim->'task'->>'lease_token')::UUID, v_url, v_host)
    THEN RAISE EXCEPTION 'Shared content must complete a replacement'; END IF;
  IF (SELECT image_id FROM public.captions WHERE id = v_caption) <> v_target
    OR (SELECT content FROM public.captions WHERE id = v_caption) <> 'edited while upload runs'
    OR (SELECT url FROM public.images WHERE id = v_target) <> v_url
    OR NOT EXISTS(SELECT FROM public.image_content_hashes WHERE image_id = v_target)
    THEN RAISE EXCEPTION 'Hash reuse must preserve image IDs, caption IDs, and edits'; END IF;

  BEGIN
    PERFORM public.claim_image_content_upload(v_host, 'not-a-hash');
    RAISE EXCEPTION 'Accepted malformed hash';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM = 'Accepted malformed hash' THEN RAISE; END IF;
  END;
  IF has_table_privilege('authenticated', 'public.image_content_assets', 'INSERT')
    OR has_table_privilege('anon', 'public.image_content_hashes', 'SELECT')
    OR has_function_privilege('authenticated', 'public.finish_image_content_upload(uuid,uuid,text,text)', 'EXECUTE')
    OR has_function_privilege('anon', 'public.claim_image_content_upload(text,text)', 'EXECUTE')
    THEN RAISE EXCEPTION 'Untrusted callers must not publish or inspect hash records'; END IF;
END $$;
ROLLBACK;
