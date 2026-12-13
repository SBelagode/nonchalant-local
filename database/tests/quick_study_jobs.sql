SET ROLE service_role;
DO $$
DECLARE
  actor UUID := '00000000-0000-4000-8000-000000000001';
  other_actor UUID := '00000000-0000-4000-8000-000000000002';
  job UUID := '00000000-0000-4000-8000-000000000010';
  tasks JSONB := '[{"sourceUrl":"https://external.example/shared.jpg","sourceImageId":null,"rows":[
    {"key":"a","ordinal":0,"caption":"one","flavorId":7,"userId":"00000000-0000-4000-8000-000000000002","meta":{"source":"original"}},
    {"key":"b","ordinal":1,"caption":"two","flavorId":999,"userId":"00000000-0000-4000-8000-000000000099","meta":null}]},
    {"sourceUrl":"https://external.example/other.jpg","sourceImageId":null,"rows":[
    {"key":"c","ordinal":2,"caption":"three","flavorId":null,"userId":null,"meta":null}]}]';
  first_task public.quick_study_import_tasks;
  second_task public.quick_study_import_tasks;
  claim JSONB;
  token UUID;
  old_token UUID;
  snapshot JSONB;
  old_rows JSONB;
  count_tasks INTEGER;
  old_image UUID;
  cap UUID;
BEGIN
  ASSERT public.submit_quick_study_import_job(job, actor, '{"immutable":true}', tasks) = job;
  ASSERT public.submit_quick_study_import_job(job, actor, '{"immutable":true}', '[]') = job, 'Lost response resubmits same job';
  SELECT count(*) INTO count_tasks FROM quick_study_import_tasks WHERE job_id = job;
  ASSERT count_tasks = 2, 'Shared source has exactly one image task';
  BEGIN
    PERFORM public.submit_quick_study_import_job(job, actor, '{"immutable":false}', '[]');
    RAISE EXCEPTION 'Expected immutable request conflict';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    ASSERT SQLERRM = 'Import ID already used with different inputs';
  END;
  BEGIN
    PERFORM public.submit_quick_study_import_job(job, other_actor, '{"immutable":true}', '[]');
    RAISE EXCEPTION 'Expected actor conflict';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    ASSERT SQLERRM = 'Import ID already used with different inputs';
  END;
  ASSERT public.get_quick_study_import_job(job, other_actor) IS NULL, 'Another user cannot read job';
  ASSERT public.get_quick_study_import_job(job, actor)->>'status' = 'queued';

  SELECT count(*) INTO count_tasks FROM public.dispatch_quick_study_import_tasks(job);
  ASSERT count_tasks = 2;
  SELECT count(*) INTO count_tasks FROM public.dispatch_quick_study_import_tasks(job);
  ASSERT count_tasks = 0, 'Dispatcher reservations prevent immediate duplicate sends';
  UPDATE quick_study_import_tasks SET dispatched_at = now() - interval '3 minutes' WHERE job_id = job;
  SELECT count(*) INTO count_tasks FROM public.dispatch_quick_study_import_tasks(job);
  ASSERT count_tasks = 2, 'Scheduled dispatcher recovers failed sends';

  SELECT * INTO first_task FROM quick_study_import_tasks WHERE job_id = job AND source_url LIKE '%shared.jpg';
  claim := public.claim_quick_study_import_task(first_task.id);
  token := (claim->'task'->>'lease_token')::UUID;
  ASSERT token IS NOT NULL;
  ASSERT public.claim_quick_study_import_task(first_task.id) IS NULL, 'Duplicate delivery cannot steal live lease';
  ASSERT NOT public.finish_quick_study_import_task(first_task.id, gen_random_uuid(), first_task.target_image_id, 'images.almostcrackd.ai'), 'Stale token cannot write';

  INSERT INTO images VALUES (first_task.target_image_id, 'https://images.crackd.ai/test.jpg', actor);
  BEGIN
    PERFORM public.finish_quick_study_import_task(first_task.id, token, first_task.target_image_id, 'images.almostcrackd.ai');
    RAISE EXCEPTION 'Expected environment rejection';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    ASSERT SQLERRM = 'Image must be hosted in the current environment';
  END;
  ASSERT (SELECT count(*) = 0 FROM captions);
  UPDATE images SET url = 'https://images.almostcrackd.ai/test.jpg' WHERE id = first_task.target_image_id;

  -- One invalid insert must roll back all caption inserts and task completion.
  old_rows := first_task.rows;
  UPDATE quick_study_import_tasks SET rows = jsonb_set(rows, '{1,caption}', 'null') WHERE id = first_task.id;
  BEGIN
    PERFORM public.finish_quick_study_import_task(first_task.id, token, first_task.target_image_id, 'images.almostcrackd.ai');
    RAISE EXCEPTION 'Expected NOT NULL rejection';
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;
  ASSERT (SELECT count(*) = 0 FROM captions), 'Completion inserts all captions atomically';
  ASSERT (SELECT status = 'running' FROM quick_study_import_tasks WHERE id = first_task.id);
  UPDATE quick_study_import_tasks SET rows = old_rows WHERE id = first_task.id;
  ASSERT public.finish_quick_study_import_task(first_task.id, token, first_task.target_image_id, 'images.almostcrackd.ai');
  ASSERT NOT public.finish_quick_study_import_task(first_task.id, token, first_task.target_image_id, 'images.almostcrackd.ai');
  ASSERT public.claim_quick_study_import_task(first_task.id) IS NULL;
  ASSERT (SELECT count(*) = 2 AND count(DISTINCT image_id) = 1 FROM captions), 'Exactly once captions share image';
  ASSERT (SELECT bool_and(NOT is_public AND created_by_user_id = actor AND modified_by_user_id = actor) FROM captions), 'Draft privacy and audit actor preserved';
  ASSERT (SELECT profile_id = other_actor AND humor_flavor_id = 7 AND metadata = '{"source":"original"}' FROM captions WHERE content = 'one');
  ASSERT (SELECT profile_id = actor AND humor_flavor_id IS NULL FROM captions WHERE content = 'two'), 'Missing profile/flavor falls back';

  SELECT * INTO second_task FROM quick_study_import_tasks WHERE job_id = job AND source_url LIKE '%other.jpg';
  old_image := second_task.target_image_id;
  claim := public.claim_quick_study_import_task(second_task.id);
  token := (claim->'task'->>'lease_token')::UUID;
  PERFORM public.fail_quick_study_import_task(second_task.id, token, 'HTTP 503', true);
  ASSERT (SELECT status = 'queued' AND available_at > now() FROM quick_study_import_tasks WHERE id = second_task.id), 'Transient errors back off';
  ASSERT public.claim_quick_study_import_task(second_task.id) IS NULL;
  UPDATE quick_study_import_tasks SET available_at = now() WHERE id = second_task.id;
  claim := public.claim_quick_study_import_task(second_task.id);
  old_token := (claim->'task'->>'lease_token')::UUID;
  UPDATE quick_study_import_tasks SET lease_expires_at = now() - interval '1 minute', dispatched_at = NULL WHERE id = second_task.id;
  SELECT count(*) INTO count_tasks FROM public.dispatch_quick_study_import_tasks(job);
  ASSERT count_tasks = 1, 'Terminated workers are dispatched after lease expiry';
  claim := public.claim_quick_study_import_task(second_task.id);
  token := (claim->'task'->>'lease_token')::UUID;
  ASSERT token <> old_token;
  ASSERT NOT public.finish_quick_study_import_task(second_task.id, old_token, old_image, 'images.almostcrackd.ai');
  PERFORM public.fail_quick_study_import_task(second_task.id, old_token, 'stale failure', false);
  ASSERT (SELECT status = 'running' FROM quick_study_import_tasks WHERE id = second_task.id);
  PERFORM public.fail_quick_study_import_task(second_task.id, token, 'HTTP 400', false);
  snapshot := public.get_quick_study_import_job(job, actor);
  ASSERT snapshot->>'status' = 'partially_completed';
  ASSERT snapshot->'progress' = '{"total":2,"completed":1,"failed":1}';
  ASSERT jsonb_array_length(snapshot->'rows') = 3;

  ASSERT public.retry_quick_study_import_job(job, actor) = 1, 'Explicit retry resets only failed tasks';
  ASSERT (SELECT status = 'completed' FROM quick_study_import_tasks WHERE id = first_task.id);
  ASSERT (SELECT target_image_id = old_image AND attempts = 0 FROM quick_study_import_tasks WHERE id = second_task.id), 'Retries retain stable IDs';
  UPDATE quick_study_import_tasks SET attempts = 4 WHERE id = second_task.id;
  claim := public.claim_quick_study_import_task(second_task.id);
  PERFORM public.fail_quick_study_import_task(second_task.id, (claim->'task'->>'lease_token')::UUID, 'HTTP 503', true);
  ASSERT (SELECT status = 'failed' FROM quick_study_import_tasks WHERE id = second_task.id), 'Automatic retry limit is finite';

  SELECT id INTO cap FROM captions WHERE content = 'one';
  UPDATE captions SET content = 'edited' WHERE id = cap;
  ASSERT public.get_quick_study_import_job(job, actor)->'rows'->0->>'caption' = 'edited', 'Resume shows saved edits';
  DELETE FROM captions WHERE id = cap;
  ASSERT jsonb_array_length(public.get_quick_study_import_job(job, actor)->'rows') = 2, 'Resume does not resurrect deletions';
END;
$$;
RESET ROLE;
DO $$
BEGIN
  ASSERT NOT has_table_privilege('authenticated', 'public.quick_study_import_jobs', 'SELECT');
  ASSERT NOT has_table_privilege('anon', 'public.quick_study_import_tasks', 'INSERT');
  ASSERT NOT has_function_privilege('authenticated', 'public.get_quick_study_import_job(uuid,uuid)', 'EXECUTE');
  ASSERT NOT has_function_privilege('anon', 'public.finish_quick_study_import_task(uuid,uuid,uuid,text)', 'EXECUTE');
END;
$$;
SELECT 'Quick Study queue database invariants passed' AS result;
