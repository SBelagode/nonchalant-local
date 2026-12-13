\set ON_ERROR_STOP on
SET ROLE service_role;
DO $$
DECLARE
  user1 UUID := '00000000-0000-4000-8000-000000000001';
  user2 UUID := '00000000-0000-4000-8000-000000000002';
  plan JSONB := '[{"imageId":"00000000-0000-4000-8000-000000000003","humorFlavorId":1,"captionCount":null,"steps":[{"step":{"id":1}},{"step":{"id":2}}]}]';
  job1 UUID;
  job2 UUID;
  task1 UUID;
  task2 UUID;
  lease1 UUID;
  lease2 UUID;
  claimed JSONB;
  count_before BIGINT;
  iteration INTEGER;
BEGIN
  ASSERT NOT has_table_privilege('authenticated', 'public.caption_generation_jobs', 'SELECT'), 'Jobs must not be publicly readable';
  ASSERT NOT has_function_privilege('anon', 'public.claim_caption_generation_task(uuid)', 'EXECUTE'), 'Worker functions must be private';

  job1 := public.submit_caption_generation_job(user1, NULL, 'same-key', '{"studyId":1}', plan);
  ASSERT job1 = public.submit_caption_generation_job(user1, NULL, 'same-key', '{"studyId":1}', plan), 'Submission must be idempotent';
  ASSERT (SELECT count(*) FROM public.caption_requests) = 1, 'Duplicate submission inserted a caption request';
  BEGIN
    PERFORM public.submit_caption_generation_job(user1, NULL, 'same-key', '{"studyId":2}', plan);
    RAISE EXCEPTION 'Expected an idempotency conflict';
  EXCEPTION WHEN raise_exception THEN
    ASSERT SQLERRM = 'Idempotency key already used with different inputs';
  END;
  job2 := public.submit_caption_generation_job(user2, NULL, 'same-key', '{}', plan);
  ASSERT job1 <> job2, 'Idempotency keys must be scoped to owner';
  ASSERT public.get_caption_generation_job(job1, user2, NULL) IS NULL, 'Cross-user status read leaked';
  ASSERT public.get_caption_generation_job(job1, NULL, 'test-client') IS NULL, 'Cross-client status read leaked';
  ASSERT public.get_caption_generation_job(job1, user1, NULL)->>'jobId' = job1::TEXT;
  ASSERT NOT (public.get_caption_generation_job(job1, user1, NULL)->'tasks'->0 ? 'steps'), 'Status leaked prompts';

  SELECT count(*) INTO count_before FROM public.caption_requests;
  BEGIN
    PERFORM public.submit_caption_generation_job(user1, NULL, 'invalid-plan', '{}',
      jsonb_set(plan, '{0,steps}', '[]'));
    RAISE EXCEPTION 'Expected invalid plan rejection';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  ASSERT NOT EXISTS (SELECT FROM public.caption_generation_jobs WHERE idempotency_key = 'invalid-plan'), 'Partial submission persisted';
  ASSERT (SELECT count(*) FROM public.caption_requests) = count_before, 'Failed submission left an orphan request';

  SELECT id INTO task1 FROM public.caption_generation_tasks WHERE job_id = job1;
  SELECT id INTO task2 FROM public.caption_generation_tasks WHERE job_id = job2;
  ASSERT (SELECT count(*) FROM public.dispatch_caption_generation_tasks(job1)) = 1;
  ASSERT (SELECT count(*) FROM public.dispatch_caption_generation_tasks(job1)) = 0, 'Dispatch reservation was ignored';
  UPDATE public.caption_generation_tasks SET dispatched_at = now() - interval '3 minutes' WHERE id = task1;
  ASSERT (SELECT count(*) FROM public.dispatch_caption_generation_tasks(job1)) = 1, 'Lost queue send was not recovered';

  claimed := public.claim_caption_generation_task(task1);
  lease1 := (claimed->'task'->>'lease_token')::UUID;
  ASSERT public.claim_caption_generation_task(task1) IS NULL, 'Two workers acquired the same task';
  ASSERT NOT public.checkpoint_caption_generation_task(task1, gen_random_uuid(), 'wrong lease', NULL);
  ASSERT public.checkpoint_caption_generation_task(task1, lease1, 'first output', NULL);
  ASSERT NOT public.checkpoint_caption_generation_task(task1, lease1, 'duplicate output', NULL);
  claimed := public.claim_caption_generation_task(task1);
  lease2 := (claimed->'task'->>'lease_token')::UUID;
  ASSERT claimed->'task'->'outputs' = '["first output"]', 'Checkpoint was not restored';
  ASSERT (claimed->'task'->>'attempts')::INTEGER = 1, 'Attempts must reset for the next step';

  -- A study deleted after submission must not leave half-published captions.
  UPDATE public.caption_generation_jobs SET request = '{"studyId":999}' WHERE id = job1;
  BEGIN
    PERFORM public.checkpoint_caption_generation_task(task1, lease2, 'final output', ARRAY['joke one', 'joke two']);
    RAISE EXCEPTION 'Expected missing study failure';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  ASSERT (SELECT count(*) FROM public.captions) = 0, 'Failed completion left captions behind';
  ASSERT (SELECT status FROM public.caption_generation_tasks WHERE id = task1) = 'running';
  UPDATE public.caption_generation_jobs SET request = '{"studyId":1}' WHERE id = job1;
  ASSERT public.checkpoint_caption_generation_task(task1, lease2, 'final output', ARRAY['joke one', 'joke two']);
  ASSERT NOT public.checkpoint_caption_generation_task(task1, lease2, 'duplicate', ARRAY['duplicate']);
  ASSERT public.claim_caption_generation_task(task1) IS NULL, 'Completed task was claimed';
  ASSERT (SELECT count(*) FROM public.captions) = 2;
  ASSERT (SELECT count(*) FROM public.study_caption_mappings) = 2;
  ASSERT (SELECT bool_and(created_by_user_id = user1 AND is_public) FROM public.captions);

  claimed := public.claim_caption_generation_task(task2);
  lease1 := (claimed->'task'->>'lease_token')::UUID;
  UPDATE public.caption_generation_tasks SET lease_expires_at = now() - interval '1 minute' WHERE id = task2;
  claimed := public.claim_caption_generation_task(task2);
  lease2 := (claimed->'task'->>'lease_token')::UUID;
  ASSERT lease1 <> lease2, 'Expired lease was not replaced';
  ASSERT NOT public.checkpoint_caption_generation_task(task2, lease1, 'stale worker', NULL);
  PERFORM public.fail_caption_generation_task(task2, lease1, 'stale failure', FALSE);
  ASSERT (SELECT status FROM public.caption_generation_tasks WHERE id = task2) = 'running', 'Stale failure overwrote new worker';
  PERFORM public.fail_caption_generation_task(task2, lease2, 'rate limited', TRUE);
  ASSERT public.claim_caption_generation_task(task2) IS NULL, 'Retry backoff was ignored';
  FOR iteration IN 3..5 LOOP
    UPDATE public.caption_generation_tasks SET available_at = now() WHERE id = task2;
    claimed := public.claim_caption_generation_task(task2);
    PERFORM public.fail_caption_generation_task(task2, (claimed->'task'->>'lease_token')::UUID, 'still failing', TRUE);
  END LOOP;
  ASSERT (SELECT status FROM public.caption_generation_tasks WHERE id = task2) = 'failed', 'Retry limit was not enforced';
  ASSERT public.claim_caption_generation_task(task2) IS NULL;

  job2 := public.submit_caption_generation_job(NULL, 'test-client', 'machine-job', '{}', plan);
  SELECT id INTO task2 FROM public.caption_generation_tasks WHERE job_id = job2;
  FOR iteration IN 1..2 LOOP
    claimed := public.claim_caption_generation_task(task2);
    PERFORM public.checkpoint_caption_generation_task(task2, (claimed->'task'->>'lease_token')::UUID,
      'output', CASE WHEN iteration = 2 THEN ARRAY['machine joke'] ELSE NULL END);
  END LOOP;
  ASSERT EXISTS (SELECT FROM public.captions WHERE content = 'machine joke' AND profile_id IS NULL
    AND created_by_client_id = 'test-client' AND NOT is_public), 'Machine attribution or visibility lost';
END;
$$;
RESET ROLE;
SELECT 'Caption job database tests passed' AS result;
