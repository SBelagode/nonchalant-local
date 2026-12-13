-- Additive durable execution for Too Soon. Apply only this migration after
-- verifying the target schema; 022-024 are guarded staging maintenance records.
BEGIN;
CREATE TABLE public.matrix_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 200),
  request jsonb NOT NULL,
  context jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, idempotency_key)
);
CREATE TABLE public.matrix_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.matrix_jobs(id) ON DELETE CASCADE,
  position integer NOT NULL,
  plan jsonb NOT NULL,
  state jsonb NOT NULL DEFAULT '{"cursor":0,"values":{},"records":[],"failures":{}}',
  status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','running','completed','failed')),
  attempts integer NOT NULL DEFAULT 0,
  lease_token uuid,
  lease_expires_at timestamptz,
  dispatch_after timestamptz NOT NULL DEFAULT now(),
  dispatch_reserved_until timestamptz,
  error text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(job_id, position)
);
CREATE TABLE public.matrix_output_targets (
 user_id uuid NOT NULL REFERENCES auth.users(id),image_id uuid NOT NULL,flavor_id bigint NOT NULL,step_id bigint NOT NULL,
 job_id uuid NOT NULL REFERENCES public.matrix_jobs(id) ON DELETE CASCADE,
 PRIMARY KEY(user_id,image_id,flavor_id,step_id)
);
ALTER TABLE public.matrix_output_targets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.matrix_output_targets FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.matrix_output_targets TO service_role;
CREATE INDEX matrix_jobs_owner_idx ON public.matrix_jobs(user_id, created_at DESC);
CREATE INDEX matrix_tasks_pending_idx ON public.matrix_tasks(dispatch_after) WHERE status IN ('queued','running');
ALTER TABLE public.matrix_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.matrix_tasks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.matrix_jobs, public.matrix_tasks FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.matrix_jobs, public.matrix_tasks TO service_role;

CREATE FUNCTION public.submit_matrix_job(p_user_id uuid,p_key text,p_request jsonb,p_context jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE j public.matrix_jobs; item jsonb; node jsonb; dest jsonb; n integer := 0;
BEGIN
  -- Serialize same-owner/key submissions, including the initially absent row.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text || ':' || p_key, 0));
  SELECT * INTO j FROM matrix_jobs WHERE user_id=p_user_id AND idempotency_key=p_key;
  IF FOUND THEN
    IF j.request <> p_request THEN RAISE EXCEPTION 'Idempotency key already used with different inputs' USING ERRCODE='22023'; END IF;
    RETURN j.id;
  END IF;
  IF jsonb_array_length(p_request->'plans') NOT BETWEEN 1 AND 1000 THEN RAISE EXCEPTION 'Invalid plan count'; END IF;
  INSERT INTO matrix_jobs(user_id,idempotency_key,request,context) VALUES(p_user_id,p_key,p_request,p_context) RETURNING * INTO j;
  FOR item IN SELECT value FROM jsonb_array_elements(p_request->'plans') LOOP
    INSERT INTO matrix_tasks(job_id,position,plan,state) VALUES(j.id,n,item,
      jsonb_build_object('cursor',0,'values',COALESCE(item->'seeds','{}'),'records','[]'::jsonb,'failures','{}'::jsonb));
    FOR node IN SELECT value FROM jsonb_array_elements(item->'nodes') LOOP
      dest := node->'saveOutput';
      IF dest IS NOT NULL THEN
        INSERT INTO matrix_output_targets(user_id,image_id,flavor_id,step_id,job_id)
        VALUES(j.user_id,(item->>'imageId')::uuid,(dest->>'flavorId')::bigint,(dest->>'stepId')::bigint,j.id)
        ON CONFLICT(user_id,image_id,flavor_id,step_id) DO UPDATE SET job_id=EXCLUDED.job_id;
      END IF;
    END LOOP;
    IF item->'saveProfile' IS NOT NULL THEN
      INSERT INTO matrix_output_targets(user_id,image_id,flavor_id,step_id,job_id)
      VALUES(j.user_id,(item->>'imageId')::uuid,(item->'saveProfile'->>'flavorId')::bigint,0,j.id)
      ON CONFLICT(user_id,image_id,flavor_id,step_id) DO UPDATE SET job_id=EXCLUDED.job_id;
    END IF;
    n := n+1;
  END LOOP;
  RETURN j.id;
END $$;

-- Finalize archives for ordinary completion and for workers killed on their
-- last attempt. Keeping this in Postgres also covers dispatcher recovery.
CREATE FUNCTION public.refresh_matrix_archives(p_job_id uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE item record; rid uuid;
BEGIN
 IF to_regclass('public.ops_runs') IS NULL THEN RETURN; END IF;
 FOR item IN SELECT * FROM matrix_tasks WHERE (p_job_id IS NULL OR job_id=p_job_id) AND status='failed' AND plan->'archive' IS NOT NULL LOOP
  UPDATE ops_run_images SET status='error',error=item.error,outputs=item.state->'values',finished_datetime_utc=now()
   WHERE id=(item.plan->'archive'->>'runImageId')::uuid AND status='running';
 END LOOP;
 FOR rid IN SELECT DISTINCT (plan->'archive'->>'runId')::uuid FROM matrix_tasks WHERE (p_job_id IS NULL OR job_id=p_job_id) AND plan->'archive' IS NOT NULL LOOP
  IF EXISTS(SELECT 1 FROM matrix_tasks WHERE plan->'archive'->>'runId'=rid::text AND status IN ('queued','running')) THEN CONTINUE; END IF;
  UPDATE ops_runs SET status=CASE WHEN EXISTS(SELECT 1 FROM matrix_tasks WHERE plan->'archive'->>'runId'=rid::text AND status='failed') THEN 'error' ELSE 'done' END,
   finished_datetime_utc=now(),caption_count=(SELECT COALESCE(sum(jsonb_array_length(COALESCE(state->'completion'->'captions','[]'))),0) FROM matrix_tasks WHERE plan->'archive'->>'runId'=rid::text),
   export_json=(SELECT COALESCE(jsonb_agg(row),'[]') FROM matrix_tasks mt CROSS JOIN LATERAL jsonb_array_elements(COALESCE(mt.state->'completion'->'exportRows','[]')) row WHERE mt.plan->'archive'->>'runId'=rid::text)
   WHERE id=rid AND status='running';
 END LOOP;
END $$;

CREATE FUNCTION public.dispatch_matrix_tasks(p_job_id uuid DEFAULT NULL)
RETURNS TABLE(task_id uuid) LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN
  -- A hard timeout on the final attempt must become a visible terminal failure.
  UPDATE matrix_tasks SET status='failed',error='Worker repeatedly expired before saving its result',
    lease_token=NULL,lease_expires_at=NULL,updated_at=now()
    WHERE status='running' AND lease_expires_at <= now() AND attempts >= 5
      AND (p_job_id IS NULL OR job_id=p_job_id);
  PERFORM refresh_matrix_archives(p_job_id);
  RETURN QUERY
  WITH ready AS (
    SELECT id FROM matrix_tasks WHERE
      (p_job_id IS NULL OR job_id=p_job_id) AND dispatch_after <= now()
      AND (dispatch_reserved_until IS NULL OR dispatch_reserved_until <= now())
      AND (status='queued' OR (status='running' AND lease_expires_at <= now()))
      ORDER BY dispatch_after,position FOR UPDATE SKIP LOCKED LIMIT 100
  )
  UPDATE matrix_tasks t SET dispatch_reserved_until=now()+interval '2 minutes'
    FROM ready WHERE t.id=ready.id RETURNING t.id;
END $$;

CREATE FUNCTION public.claim_matrix_task(p_task_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t public.matrix_tasks; j public.matrix_jobs;
BEGIN
  SELECT * INTO t FROM matrix_tasks WHERE id=p_task_id FOR UPDATE;
  IF NOT FOUND OR t.dispatch_after > now() OR t.status IN ('completed','failed')
    OR (t.status='running' AND t.lease_expires_at > now()) THEN RETURN NULL; END IF;
  IF t.attempts >= 5 THEN
    UPDATE matrix_tasks SET status='failed',error='Worker attempts exhausted',lease_token=NULL,lease_expires_at=NULL WHERE id=t.id;
    PERFORM refresh_matrix_archives(t.job_id);
    RETURN NULL;
  END IF;
  UPDATE matrix_tasks SET status='running',attempts=attempts+1,lease_token=gen_random_uuid(),
    lease_expires_at=now()+interval '13 minutes',dispatch_reserved_until=NULL,updated_at=now()
    WHERE id=t.id RETURNING * INTO t;
  SELECT * INTO j FROM matrix_jobs WHERE id=t.job_id;
  RETURN jsonb_build_object('task',to_jsonb(t),'userId',j.user_id,'createdAt',j.created_at,'context',j.context);
END $$;

CREATE FUNCTION public.checkpoint_matrix_task(p_task_id uuid,p_lease_token uuid,p_state jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t public.matrix_tasks; j public.matrix_jobs; done boolean; rec jsonb; node jsonb;
  save jsonb; cr bigint; previous_count integer; rid uuid; riid uuid; complete jsonb; workflow jsonb; entry jsonb; profile_revision text; new_caption_id uuid; owner_pick jsonb; caption_ids jsonb := '[]';
BEGIN
  SELECT * INTO t FROM matrix_tasks WHERE id=p_task_id FOR UPDATE;
  IF NOT FOUND OR t.status <> 'running' OR t.lease_token IS DISTINCT FROM p_lease_token OR t.lease_expires_at <= now() THEN RETURN false; END IF;
  SELECT * INTO j FROM matrix_jobs WHERE id=t.job_id FOR UPDATE;
  done := (p_state->>'cursor')::integer >= jsonb_array_length(t.plan->'nodes');
  previous_count := jsonb_array_length(t.state->'records');
  -- Fenced checkpoint and archive writes share one transaction.
  IF t.plan->'archive' IS NOT NULL THEN
    rid := (t.plan->'archive'->>'runId')::uuid;
    riid := (t.plan->'archive'->>'runImageId')::uuid;
    IF NOT EXISTS(SELECT 1 FROM ops_run_images i JOIN ops_runs r ON r.id=i.ops_run_id
      WHERE i.id=riid AND r.id=rid AND r.profile_id=j.user_id) THEN RAISE EXCEPTION 'Archive owner mismatch'; END IF;
    FOR rec IN SELECT value FROM jsonb_array_elements(p_state->'records') WITH ORDINALITY x(value,n) WHERE n>previous_count LOOP
      SELECT value INTO node FROM jsonb_array_elements(t.plan->'nodes') WHERE value->>'key'=rec->>'key';
      INSERT INTO ops_run_steps(ops_run_id,ops_run_image_id,op_key,op_title,position,branch_index,branch_label,
        humor_flavor_step_id,step_order_by,provider_model_id,llm_temperature,include_image,system_prompt,user_prompt,prior_outputs,output,error,duration_ms)
      VALUES(rid,riid,rec->>'key',COALESCE(node->>'title',rec->>'title'),COALESCE((node->>'stepOrder')::integer,(rec->>'stepOrder')::integer,0),(rec->>'branchIndex')::integer,rec->>'branchLabel',
        COALESCE((node->>'stepId')::bigint,(rec->>'stepId')::bigint),COALESCE((node->>'stepOrder')::integer,(rec->>'stepOrder')::integer),COALESCE(node->'input'->>'providerModelId',rec->'input'->>'providerModelId'),COALESCE(node->'input'->>'temperature',rec->'input'->>'temperature')::numeric,
        COALESCE(node->'input'->>'includeImage',rec->'input'->>'includeImage')::boolean,rec->>'resolvedSystemPrompt',rec->>'resolvedUserPrompt',rec->'priorOutputs',rec->>'text',rec->>'error',(rec->>'durationMs')::integer);
    END LOOP;
    complete := p_state->'completion';
    workflow := t.plan->'nodes'->0->'constants'->'workflow';
    IF done AND workflow IS NOT NULL THEN
      SELECT value INTO entry FROM jsonb_array_elements(workflow->'catalog') WHERE value->>'key'=p_state->'values'->'results'->0->>'image_key';
      IF entry IS NOT NULL THEN UPDATE ops_run_images SET image_id=(entry->'image'->>'id')::uuid,image_url=entry->'image'->>'url' WHERE id=riid; END IF;
    END IF;
    UPDATE ops_run_images SET outputs=COALESCE(complete->'archiveOutputs',p_state->'values'),status=CASE WHEN done THEN CASE WHEN p_state->'failures'='{}'::jsonb THEN 'done' ELSE 'error' END ELSE 'running' END,
      error=CASE WHEN p_state->'failures'='{}'::jsonb THEN NULL ELSE (p_state->'failures')::text END,
      final_output=complete->>'finalOutput',captions=complete->'captions',
      finished_datetime_utc=CASE WHEN done THEN now() ELSE NULL END WHERE id=riid;
  END IF;
  FOR rec IN SELECT value FROM jsonb_array_elements(p_state->'records') WITH ORDINALITY x(value,n) WHERE n>previous_count LOOP
    SELECT value INTO node FROM jsonb_array_elements(t.plan->'nodes') WHERE value->>'key'=rec->>'key';
    save := node->'saveOutput';
    IF save IS NOT NULL AND rec->>'ok'='true' AND t.plan->>'imageId' IS NOT NULL THEN
      -- Serialize writers for the same destination. A newer request or manual
      -- save wins; a late worker never deletes its result.
      PERFORM pg_advisory_xact_lock(hashtextextended(j.user_id::text || ':' || (save->>'flavorId') || ':' || (save->>'stepId') || ':' || (t.plan->>'imageId'),0));
      IF EXISTS(SELECT 1 FROM matrix_output_targets WHERE user_id=j.user_id AND image_id=(t.plan->>'imageId')::uuid AND flavor_id=(save->>'flavorId')::bigint AND step_id=(save->>'stepId')::bigint AND job_id=j.id)
        AND EXISTS(SELECT 1 FROM humor_flavor_steps s WHERE id=(save->>'stepId')::bigint AND humor_flavor_id=(save->>'flavorId')::bigint
          AND to_jsonb(s)=j.context->'destinations'->((save->>'flavorId')||':'||(save->>'stepId')))
        AND NOT EXISTS(SELECT 1 FROM llm_model_responses r JOIN caption_requests c ON c.id=r.caption_request_id
          WHERE c.image_id=(t.plan->>'imageId')::uuid AND c.profile_id=j.user_id AND r.humor_flavor_step_id=(save->>'stepId')::bigint AND r.created_datetime_utc>j.created_at) THEN
        SELECT id INTO cr FROM caption_requests WHERE image_id=(t.plan->>'imageId')::uuid AND profile_id=j.user_id ORDER BY id LIMIT 1;
        IF cr IS NULL THEN INSERT INTO caption_requests(image_id,profile_id,created_by_user_id,modified_by_user_id) VALUES((t.plan->>'imageId')::uuid,j.user_id,j.user_id,j.user_id) RETURNING id INTO cr; END IF;
        DELETE FROM llm_model_responses WHERE humor_flavor_id=(save->>'flavorId')::bigint AND humor_flavor_step_id=(save->>'stepId')::bigint
          AND created_datetime_utc <=j.created_at
          AND caption_request_id IN (SELECT id FROM caption_requests WHERE image_id=(t.plan->>'imageId')::uuid AND profile_id=j.user_id);
        INSERT INTO llm_model_responses(caption_request_id,humor_flavor_id,humor_flavor_step_id,llm_model_id,llm_system_prompt,llm_user_prompt,llm_model_response,llm_temperature,processing_time_seconds,profile_id,created_by_user_id,modified_by_user_id,created_datetime_utc)
        VALUES(cr,(save->>'flavorId')::bigint,(save->>'stepId')::bigint,(save->>'modelId')::bigint,rec->>'resolvedSystemPrompt',rec->>'resolvedUserPrompt',rec->>'text',(node->'input'->>'temperature')::numeric,(rec->>'durationMs')::numeric/1000,j.user_id,j.user_id,j.user_id,j.created_at);
      END IF;
    END IF;
  END LOOP;
  IF done AND t.plan->'saveProfile' IS NOT NULL AND p_state->'failures'='{}'::jsonb THEN
    save := t.plan->'saveProfile';
    PERFORM pg_advisory_xact_lock(hashtextextended((t.plan->>'imageId') || ':' || (save->>'flavorId'),0));
    IF EXISTS(SELECT 1 FROM matrix_output_targets WHERE user_id=j.user_id AND image_id=(t.plan->>'imageId')::uuid AND flavor_id=(save->>'flavorId')::bigint AND step_id=0 AND job_id=j.id) THEN
      SELECT modified_datetime_utc::text INTO profile_revision FROM image_reaction_profiles WHERE image_id=(t.plan->>'imageId')::uuid AND humor_flavor_id=(save->>'flavorId')::bigint;
      IF profile_revision::timestamptz IS NOT DISTINCT FROM (j.context->'profileRevisions'->>((t.plan->>'imageId')||':'||(save->>'flavorId')))::timestamptz THEN
        INSERT INTO image_reaction_profiles(image_id,humor_flavor_id,step_outputs,search_card,prompt_hash,profile_id,modified_datetime_utc)
        VALUES((t.plan->>'imageId')::uuid,(save->>'flavorId')::bigint,p_state->'values',p_state->'completion'->'profileCard',save->>'promptHash',j.user_id,now())
        ON CONFLICT(image_id,humor_flavor_id) DO UPDATE SET step_outputs=EXCLUDED.step_outputs,search_card=EXCLUDED.search_card,prompt_hash=EXCLUDED.prompt_hash,profile_id=EXCLUDED.profile_id,modified_datetime_utc=EXCLUDED.modified_datetime_utc
        WHERE image_reaction_profiles.modified_datetime_utc IS NOT DISTINCT FROM (j.context->'profileRevisions'->>((t.plan->>'imageId')||':'||(save->>'flavorId')))::timestamptz;
      END IF;
    END IF;
  END IF;
  workflow := t.plan->'nodes'->0->'constants'->'workflow';
  IF done AND workflow->'persistStudy' IS NOT NULL THEN
    save := workflow->'persistStudy';
    FOR rec IN SELECT value FROM jsonb_array_elements(COALESCE(p_state->'values'->'results','[]')) WITH ORDINALITY x(value,n) LOOP
      SELECT value INTO entry FROM jsonb_array_elements(workflow->'catalog') WHERE value->>'key'=rec->>'image_key';
      IF entry IS NULL OR NOT(j.context->'images' ? (entry->'image'->>'id')) THEN RAISE EXCEPTION 'Study image is outside the authorized snapshot'; END IF;
      SELECT id INTO cr FROM caption_requests WHERE image_id=(entry->'image'->>'id')::uuid AND profile_id=j.user_id ORDER BY id LIMIT 1;
      IF cr IS NULL THEN INSERT INTO caption_requests(image_id,profile_id,created_by_user_id,modified_by_user_id) VALUES((entry->'image'->>'id')::uuid,j.user_id,j.user_id,j.user_id) RETURNING id INTO cr; END IF;
      INSERT INTO captions(content,image_id,humor_flavor_id,caption_request_id,profile_id,is_public,created_by_user_id,modified_by_user_id)
      VALUES(rec->>'caption',(entry->'image'->>'id')::uuid,(save->>'flavorId')::bigint,cr,j.user_id,false,j.user_id,j.user_id) RETURNING id INTO new_caption_id;
      caption_ids := caption_ids || to_jsonb(new_caption_id);
      SELECT pick.value INTO owner_pick FROM jsonb_array_elements(COALESCE(p_state->'values'->'picks','[]')) pick
      WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(COALESCE(p_state->'values'->'jokesByKey'->(pick.value->>'pickKey'),'[]')) joke WHERE joke->>'caption'=rec->>'caption') LIMIT 1;
      INSERT INTO llm_model_responses(caption_request_id,humor_flavor_id,humor_flavor_step_id,llm_model_id,llm_system_prompt,llm_user_prompt,llm_model_response,llm_temperature,processing_time_seconds,profile_id,created_by_user_id,modified_by_user_id)
      VALUES(cr,(save->>'flavorId')::bigint,(save->>'rankStepId')::bigint,(j.context->'destinations'->((save->>'flavorId')||':'||(save->>'rankStepId'))->>'llm_model_id')::bigint,
        'reverse-study-result',workflow->>'moment',jsonb_build_object('moment',workflow->>'moment','caption',rec->>'caption','rank',jsonb_array_length(caption_ids),'image_key',rec->>'image_key','entity',COALESCE(owner_pick->>'entity',''),'emotional_alignment',COALESCE((owner_pick->>'emotional_alignment')::numeric,0))::text,NULL,0,j.user_id,j.user_id,j.user_id);
    END LOOP;
    p_state := jsonb_set(p_state,'{captionIds}',caption_ids);
  END IF;
  UPDATE matrix_tasks SET state=p_state,status=CASE WHEN done THEN CASE WHEN p_state->'failures'='{}'::jsonb THEN 'completed' ELSE 'failed' END ELSE 'queued' END,
    error=CASE WHEN p_state->'failures'='{}'::jsonb THEN NULL ELSE (p_state->'failures')::text END,
    attempts=0,lease_token=NULL,lease_expires_at=NULL,dispatch_after=now(),dispatch_reserved_until=NULL,updated_at=now() WHERE id=t.id;
  PERFORM refresh_matrix_archives(j.id);
  RETURN true;
END $$;

CREATE FUNCTION public.fail_matrix_task(p_task_id uuid,p_lease_token uuid,p_error text,p_retryable boolean,p_failure_state jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE t public.matrix_tasks;
BEGIN
  SELECT * INTO t FROM matrix_tasks WHERE id=p_task_id FOR UPDATE;
  IF NOT FOUND OR t.status<>'running' OR t.lease_token IS DISTINCT FROM p_lease_token OR t.lease_expires_at <= now() THEN RETURN false; END IF;
  IF p_retryable AND t.attempts<5 THEN
    UPDATE matrix_tasks SET status='queued',error=left(p_error,500),lease_token=NULL,lease_expires_at=NULL,
      dispatch_after=now()+make_interval(secs=>LEAST(300,5*power(2,attempts-1))::integer),dispatch_reserved_until=NULL,updated_at=now() WHERE id=t.id;
    RETURN true;
  END IF;
  RETURN checkpoint_matrix_task(p_task_id,p_lease_token,p_failure_state);
END $$;

-- Status never loads prompt/output blobs over PostgREST.
CREATE FUNCTION public.matrix_job_progress(p_job_id uuid,p_user_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',t.id,'key',t.plan->>'key','view',t.plan->'view','status',t.status,'attempts',t.attempts,'error',t.error,'updatedAt',t.updated_at,
   'completedSteps',CASE WHEN t.plan->'nodes'->0->>'transform'='reverse-v1' THEN jsonb_array_length(t.state->'records') ELSE (t.state->>'cursor')::integer END,
   'totalSteps',CASE WHEN t.plan->'nodes'->0->>'transform'='reverse-v1' THEN jsonb_array_length(t.state->'records')+CASE WHEN t.status IN ('completed','failed') THEN 0 ELSE 1 END ELSE jsonb_array_length(t.plan->'nodes') END) ORDER BY t.position),'[]')
 FROM matrix_tasks t JOIN matrix_jobs j ON j.id=t.job_id WHERE j.id=p_job_id AND j.user_id=p_user_id;
$$;

-- Page individual records and value elements, rather than returning a whole
-- multi-megabyte workflow state as one indivisible task result.
CREATE FUNCTION public.matrix_job_result_chunks(p_job_id uuid,p_user_id uuid,p_offset integer,p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
 WITH tasks AS (SELECT t.* FROM matrix_tasks t JOIN matrix_jobs j ON j.id=t.job_id WHERE j.id=p_job_id AND j.user_id=p_user_id),
 chunks AS (
  SELECT t.position,t.id,0 AS section,''::text AS name,0::bigint AS n,jsonb_build_object('taskId',t.id,'section','task','value',jsonb_build_object('id',t.id,'key',t.plan->>'key','plan',t.plan,'view',t.plan->'view','status',t.status,'attempts',t.attempts,'error',t.error,'updatedAt',t.updated_at,'completedSteps',(t.state->>'cursor')::integer,'totalSteps',jsonb_array_length(t.plan->'nodes'),'state',jsonb_build_object('cursor',t.state->'cursor','values','{}'::jsonb,'records','[]'::jsonb,'failures','{}'::jsonb))) AS chunk FROM tasks t
  UNION ALL SELECT t.position,t.id,1,'',r.n,jsonb_build_object('taskId',t.id,'section','record','index',r.n-1,'value',r.value) FROM tasks t CROSS JOIN LATERAL jsonb_array_elements(t.state->'records') WITH ORDINALITY r(value,n)
  UNION ALL SELECT t.position,t.id,2,v.key,0,jsonb_build_object('taskId',t.id,'section','value','name',v.key,'value',v.value) FROM tasks t CROSS JOIN LATERAL jsonb_each(t.state->'values') v WHERE jsonb_typeof(v.value)<>'array'
  UNION ALL SELECT t.position,t.id,3,v.key,r.n,jsonb_build_object('taskId',t.id,'section','array-item','name',v.key,'index',r.n-1,'value',r.value) FROM tasks t CROSS JOIN LATERAL jsonb_each(t.state->'values') v CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.value)='array' THEN v.value ELSE '[]'::jsonb END) WITH ORDINALITY r(value,n)
  UNION ALL SELECT t.position,t.id,2,v.key,0,jsonb_build_object('taskId',t.id,'section','value','name',v.key,'value',v.value) FROM tasks t CROSS JOIN LATERAL jsonb_each(t.state->'values') v WHERE v.value='[]'::jsonb
  UNION ALL SELECT t.position,t.id,4,v.key,0,jsonb_build_object('taskId',t.id,'section','failure','name',v.key,'value',v.value) FROM tasks t CROSS JOIN LATERAL jsonb_each(t.state->'failures') v
  UNION ALL SELECT t.position,t.id,5,v.key,0,jsonb_build_object('taskId',t.id,'section','metadata','name',v.key,'value',v.value) FROM tasks t CROSS JOIN LATERAL jsonb_each(t.state) v WHERE v.key NOT IN ('cursor','values','records','failures')
 ), fragments AS (
 SELECT position,section,name,n,part,jsonb_build_object('id',id::text||':'||section::text||':'||name||':'||n::text,'part',part,
  'last',(part+1)*250000>=length(chunk::text),'text',substring(chunk::text FROM part*250000+1 FOR 250000)) AS fragment
 FROM chunks CROSS JOIN LATERAL generate_series(0,greatest(0,(length(chunk::text)-1)/250000)) part
 ) SELECT COALESCE(jsonb_agg(fragment),'[]') FROM (SELECT fragment FROM fragments ORDER BY position,section,name,n,part OFFSET greatest(p_offset,0) LIMIT least(greatest(p_limit,1),100)) page;
$$;

REVOKE ALL ON FUNCTION public.matrix_job_progress(uuid,uuid),public.matrix_job_result_chunks(uuid,uuid,integer,integer),public.refresh_matrix_archives(uuid),public.submit_matrix_job(uuid,text,jsonb,jsonb),public.dispatch_matrix_tasks(uuid),public.claim_matrix_task(uuid),public.checkpoint_matrix_task(uuid,uuid,jsonb),public.fail_matrix_task(uuid,uuid,text,boolean,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.matrix_job_progress(uuid,uuid),public.matrix_job_result_chunks(uuid,uuid,integer,integer),public.refresh_matrix_archives(uuid),public.submit_matrix_job(uuid,text,jsonb,jsonb),public.dispatch_matrix_tasks(uuid),public.claim_matrix_task(uuid),public.checkpoint_matrix_task(uuid,uuid,jsonb),public.fail_matrix_task(uuid,uuid,text,boolean,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
