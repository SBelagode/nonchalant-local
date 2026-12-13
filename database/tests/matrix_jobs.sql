CREATE FUNCTION pg_temp.assert_true(v boolean,message text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF v IS DISTINCT FROM true THEN RAISE EXCEPTION '%',message;END IF;END $$;
DO $$
DECLARE u uuid:='00000000-0000-4000-8000-000000000001'; image uuid:='00000000-0000-4000-8000-000000000003';
 j uuid; other uuid; task uuid; claim jsonb; token uuid; request jsonb; state jsonb; context jsonb; count_before bigint;
BEGIN
 request:='{"version":1,"label":"test","sourcePath":"/","plans":[{"key":"one","imageId":"00000000-0000-4000-8000-000000000003","nodes":[{"key":"a","input":{"userPrompt":"user","systemPrompt":"system","temperature":0.7},"saveOutput":{"flavorId":1,"stepId":1,"modelId":1}},{"key":"b"}]}]}';
 context:=jsonb_build_object('destinations',jsonb_build_object('1:1',(SELECT to_jsonb(s) FROM humor_flavor_steps s WHERE id=1)));
 j:=submit_matrix_job(u,'one',request,context);
 PERFORM pg_temp.assert_true(submit_matrix_job(u,'one',request,context)=j,'duplicate submission must return same job');
 BEGIN PERFORM submit_matrix_job(u,'one',jsonb_set(request,'{label}','"different"'),context);RAISE EXCEPTION 'conflict not rejected';EXCEPTION WHEN SQLSTATE '22023' THEN NULL;END;
 other:=submit_matrix_job('00000000-0000-4000-8000-000000000002','one',request,context);
 PERFORM pg_temp.assert_true(other<>j,'idempotency must be scoped to owner');
 SELECT id INTO task FROM matrix_tasks WHERE job_id=j;
 PERFORM pg_temp.assert_true((SELECT count(*)=1 FROM dispatch_matrix_tasks(j)),'first dispatch reserves task');
 PERFORM pg_temp.assert_true((SELECT count(*)=0 FROM dispatch_matrix_tasks(j)),'dispatch reservation prevents duplicate send');
 claim:=claim_matrix_task(task);token:=(claim->'task'->>'lease_token')::uuid;
 PERFORM pg_temp.assert_true(token IS NOT NULL,'first worker claims task');
 PERFORM pg_temp.assert_true(claim_matrix_task(task) IS NULL,'duplicate worker must not claim live lease');
 state:='{"cursor":1,"values":{"a":"answer"},"records":[{"key":"a","ok":true,"text":"answer","durationMs":5,"resolvedSystemPrompt":"system","resolvedUserPrompt":"user"}],"failures":{}}';
 PERFORM pg_temp.assert_true(NOT checkpoint_matrix_task(task,gen_random_uuid(),state),'wrong lease must not checkpoint');
 PERFORM pg_temp.assert_true(checkpoint_matrix_task(task,token,state),'valid worker checkpoints');
 PERFORM pg_temp.assert_true(NOT checkpoint_matrix_task(task,token,state),'duplicate checkpoint is fenced');
 PERFORM pg_temp.assert_true((SELECT count(*)=1 FROM llm_model_responses),'checkpoint saves output exactly once');
 PERFORM pg_temp.assert_true((SELECT created_by_user_id=u AND modified_by_user_id=u FROM llm_model_responses LIMIT 1),'worker preserves actor audit');
 claim:=claim_matrix_task(task);token:=(claim->'task'->>'lease_token')::uuid;
 state:=jsonb_set(state,'{cursor}','2');
 PERFORM pg_temp.assert_true(checkpoint_matrix_task(task,token,state),'second step completes');
 PERFORM pg_temp.assert_true(claim_matrix_task(task) IS NULL,'completed tasks cannot run again');
 -- A newer submission reserves the output before its model finishes.
 j:=submit_matrix_job(u,'old',request,context);other:=submit_matrix_job(u,'new',request,context);
 SELECT id INTO task FROM matrix_tasks WHERE job_id=j;claim:=claim_matrix_task(task);token:=(claim->'task'->>'lease_token')::uuid;
 SELECT count(*) INTO count_before FROM llm_model_responses;
 PERFORM checkpoint_matrix_task(task,token,state);
 PERFORM pg_temp.assert_true((SELECT count(*)=count_before FROM llm_model_responses),'old request cannot overwrite a newer reservation');
 -- Recover a worker killed before checkpointing, rejecting the stale lease.
 SELECT id INTO task FROM matrix_tasks WHERE job_id=other;claim:=claim_matrix_task(task);token:=(claim->'task'->>'lease_token')::uuid;
 UPDATE matrix_tasks SET lease_expires_at=now()-interval '1 second' WHERE id=task;
 PERFORM pg_temp.assert_true(NOT checkpoint_matrix_task(task,token,state),'expired worker cannot checkpoint');
 claim:=claim_matrix_task(task);
 PERFORM pg_temp.assert_true((claim->'task'->>'lease_token')::uuid<>token,'replacement worker gets a fresh lease');
 token:=(claim->'task'->>'lease_token')::uuid;
 PERFORM fail_matrix_task(task,token,'rate limited',true,state);
 PERFORM pg_temp.assert_true(claim_matrix_task(task) IS NULL,'retry backoff is enforced');
 UPDATE matrix_tasks SET dispatch_after=now(),attempts=4 WHERE id=task;
 claim:=claim_matrix_task(task);token:=(claim->'task'->>'lease_token')::uuid;
 PERFORM fail_matrix_task(task,token,'rate limited',true,jsonb_set(state,'{failures}','{"b":"exhausted"}'));
 PERFORM pg_temp.assert_true((SELECT status='failed' FROM matrix_tasks WHERE id=task),'fifth failure is terminal');
 PERFORM pg_temp.assert_true(NOT has_table_privilege('authenticated','matrix_jobs','SELECT'),'raw jobs are backend-only');
 PERFORM pg_temp.assert_true(NOT has_function_privilege('authenticated','submit_matrix_job(uuid,text,jsonb,jsonb)','EXECUTE'),'submission RPC is backend-only');
END $$;
DO $$
DECLARE u uuid:='00000000-0000-4000-8000-000000000001';j uuid;t uuid;c jsonb;rid uuid;riid uuid;state jsonb;request jsonb;
BEGIN
 INSERT INTO ops_runs(humor_flavor_id,profile_id) VALUES(1,u) RETURNING id INTO rid;
 INSERT INTO ops_run_images(ops_run_id,position) VALUES(rid,0) RETURNING id INTO riid;
 request:=jsonb_build_object('plans',jsonb_build_array(jsonb_build_object('key','archived','nodes',jsonb_build_array(jsonb_build_object('key','a','input',jsonb_build_object('providerModelId','gpt-test'))),'archive',jsonb_build_object('runId',rid,'runImageId',riid))));
 j:=submit_matrix_job(u,'archive',request,'{}');SELECT id INTO t FROM matrix_tasks WHERE job_id=j;c:=claim_matrix_task(t);
 state:='{"cursor":1,"values":{"a":"answer"},"records":[{"key":"a","ok":true,"text":"answer","durationMs":10}],"failures":{},"completion":{"captions":["answer"],"finalOutput":"answer","exportRows":[{"caption":"answer"}]}}';
 PERFORM pg_temp.assert_true(checkpoint_matrix_task(t,(c->'task'->>'lease_token')::uuid,state),'archive checkpoint commits');
 PERFORM pg_temp.assert_true((SELECT count(*)=1 FROM ops_run_steps WHERE ops_run_id=rid),'archive trace saved exactly once');
 PERFORM pg_temp.assert_true((SELECT status='done' AND caption_count=1 AND jsonb_array_length(export_json)=1 FROM ops_runs WHERE id=rid),'archive finalizes without browser');
END $$;
DO $$
DECLARE u uuid:='00000000-0000-4000-8000-000000000001'; image uuid:='00000000-0000-4000-8000-000000000003';j uuid;t uuid;c jsonb;state jsonb;context jsonb;request jsonb;before_count bigint;
BEGIN
 context:=jsonb_build_object('profileRevisions',jsonb_build_object(image::text||':1',NULL),'images',jsonb_build_object(image::text,jsonb_build_object('url','https://example.test/image')),'destinations',jsonb_build_object('1:1',(SELECT to_jsonb(s) FROM humor_flavor_steps s WHERE id=1)));
 request:=jsonb_build_object('plans',jsonb_build_array(jsonb_build_object('key','profile','imageId',image,'nodes','[{"key":"1"}]'::jsonb,'saveProfile','{"flavorId":1,"promptHash":"hash","lastNode":"1"}'::jsonb)));
 j:=submit_matrix_job(u,'profile',request,context);SELECT id INTO t FROM matrix_tasks WHERE job_id=j;c:=claim_matrix_task(t);
 state:='{"cursor":1,"values":{"1":"```json\n{\"card\":\"ok\"}\n```"},"records":[],"failures":{},"completion":{"profileCard":{"card":"ok"}}}';
 PERFORM checkpoint_matrix_task(t,(c->'task'->>'lease_token')::uuid,state);
 PERFORM pg_temp.assert_true((SELECT search_card='{"card":"ok"}'::jsonb AND prompt_hash='hash' AND profile_id=u FROM image_reaction_profiles WHERE image_id=image),'profile completion persists parsed fenced JSON and actor');
 request:='{"plans":[{"key":"study","nodes":[{"key":"reverse","constants":{"workflow":{"moment":"event","persistStudy":{"flavorId":1,"rankStepId":1},"catalog":[{"key":"img1","image":{"id":"00000000-0000-4000-8000-000000000003"}}]}}}]}]}';
 j:=submit_matrix_job(u,'study',request,context);SELECT id INTO t FROM matrix_tasks WHERE job_id=j;c:=claim_matrix_task(t);
 state:='{"cursor":1,"values":{"results":[{"image_key":"img1","caption":"study caption"}]},"records":[],"failures":{}}';
 SELECT count(*) INTO before_count FROM captions;
 PERFORM checkpoint_matrix_task(t,(c->'task'->>'lease_token')::uuid,state);
 PERFORM pg_temp.assert_true((SELECT count(*)=before_count+1 FROM captions),'study results persist without the browser');
 PERFORM pg_temp.assert_true(NOT checkpoint_matrix_task(t,(c->'task'->>'lease_token')::uuid,state),'study checkpoint cannot commit twice');
 PERFORM pg_temp.assert_true((SELECT count(*)=before_count+1 FROM captions),'duplicate delivery cannot insert duplicate study captions');
END $$;
DO $$
DECLARE u uuid:='00000000-0000-4000-8000-000000000001';j uuid;t uuid;c jsonb;chunks jsonb;rebuilt jsonb;
BEGIN
 j:=submit_matrix_job(u,'large-results','{"plans":[{"key":"large","nodes":[{"key":"a"}]}]}','{}');
 SELECT id INTO t FROM matrix_tasks WHERE job_id=j;c:=claim_matrix_task(t);
 PERFORM checkpoint_matrix_task(t,(c->'task'->>'lease_token')::uuid,jsonb_build_object('cursor',1,'values',jsonb_build_object('a',repeat('x',600000)),'records','[]'::jsonb,'failures','{}'::jsonb));
 chunks:=matrix_job_result_chunks(j,u,0,100);
 PERFORM pg_temp.assert_true(jsonb_array_length(chunks)>3,'large results are fragmented for bounded HTTP responses');
 SELECT string_agg(value->>'text','' ORDER BY (value->>'part')::integer)::jsonb INTO rebuilt FROM jsonb_array_elements(chunks) WHERE value->>'id' LIKE '%:2:a:%';
 PERFORM pg_temp.assert_true(rebuilt->>'value'=repeat('x',600000),'result fragments reconstruct exact output');
 PERFORM pg_temp.assert_true(jsonb_array_length(matrix_job_result_chunks(j,'00000000-0000-4000-8000-000000000002',0,100))=0,'result RPC also enforces owner');
 PERFORM pg_temp.assert_true(matrix_job_progress(j,u)->0->>'completedSteps'='1','status uses lightweight progress');
END $$;
DO $$
DECLARE u uuid:='00000000-0000-4000-8000-000000000001';j uuid;t uuid;rid uuid;riid uuid;request jsonb;
BEGIN
 INSERT INTO ops_runs(humor_flavor_id,profile_id) VALUES(1,u) RETURNING id INTO rid;
 INSERT INTO ops_run_images(ops_run_id,position) VALUES(rid,0) RETURNING id INTO riid;
 request:=jsonb_build_object('plans',jsonb_build_array(jsonb_build_object('key','timeout','nodes','[{"key":"a"}]'::jsonb,'archive',jsonb_build_object('runId',rid,'runImageId',riid))));
 j:=submit_matrix_job(u,'killed-worker',request,'{}');SELECT id INTO t FROM matrix_tasks WHERE job_id=j;PERFORM claim_matrix_task(t);
 UPDATE matrix_tasks SET attempts=5,lease_expires_at=now()-interval '1 second' WHERE id=t;
 PERFORM dispatch_matrix_tasks(j);
 PERFORM pg_temp.assert_true((SELECT status='failed' FROM matrix_tasks WHERE id=t),'hard timeout on final attempt is visible');
 PERFORM pg_temp.assert_true((SELECT status='error' FROM ops_runs WHERE id=rid),'dispatcher finalizes archive after hard timeout');
END $$;
