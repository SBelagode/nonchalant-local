-- Each check runs as a role (and user), inside a subtransaction that is always rolled back, so
-- checks never affect one another. Outcomes: denied, rows:N, value:X, or error:SQLSTATE.
-- Expectations: denied | blocked (denied or rows:0) | allowed (rows > 0) | runs | value:X.
CREATE SCHEMA verify;
CREATE TABLE verify.checks (
  id serial PRIMARY KEY, label text, role text, sub uuid, kind text, sql text,
  before_expect text, after_expect text, before_outcome text, after_outcome text,
  area text, after030_expect text, after030_outcome text
);

-- For value checks: cast a vote as the current role, then read the caption's like_count.
CREATE FUNCTION verify.vote_and_count(p_caption uuid, p_profile uuid) RETURNS integer
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES (p_caption, p_profile, 1);
  RETURN (SELECT like_count FROM public.captions WHERE id = p_caption);
END $$;
-- Two votes by one user on one caption, then the caption's like_count.
CREATE FUNCTION verify.vote_twice(p_caption uuid, p_profile uuid) RETURNS integer
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES (p_caption, p_profile, 1);
  INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES (p_caption, p_profile, 1);
  RETURN (SELECT like_count FROM public.captions WHERE id = p_caption);
END $$;
-- Inserts the way PostgREST does: the column list is exactly the JSON payload's keys (so column
-- privileges are checked for those columns only), with RETURNING *. 'upsert' adds
-- ON CONFLICT (id) DO UPDATE, which is what supabase-js .upsert() sends by default.
CREATE FUNCTION verify.postgrest_insert(p_table text, p_payload jsonb, p_mode text DEFAULT 'insert')
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE cols text; n integer;
BEGIN
  SELECT string_agg(quote_ident(k), ', ') INTO cols FROM jsonb_object_keys(p_payload) k;
  EXECUTE format('WITH r AS (INSERT INTO public.%I (%s) SELECT %s FROM jsonb_populate_record(NULL::public.%I, $1) %s RETURNING *) SELECT count(*) FROM r',
    p_table, cols, cols, p_table,
    CASE WHEN p_mode = 'upsert' THEN 'ON CONFLICT (id) DO UPDATE SET ' ||
      (SELECT string_agg(format('%1$I = EXCLUDED.%1$I', k), ', ') FROM jsonb_object_keys(p_payload) k)
    ELSE '' END)
    INTO n USING p_payload;
  RETURN n;
END $$;
-- Funnybone's toggle flow (delete the user's votes, then insert), reporting like_count each time:
-- upvote, switch to down, remove, downvote, switch to up.
CREATE FUNCTION verify.vote_flow(p_caption uuid, p_profile uuid) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE counts text[] := '{}';
  PROCEDURE_STEPS smallint[] := ARRAY[1, -1, 0, -1, 1];
  v smallint;
BEGIN
  FOREACH v IN ARRAY PROCEDURE_STEPS LOOP
    DELETE FROM public.caption_votes WHERE caption_id = p_caption AND profile_id = p_profile;
    IF v <> 0 THEN
      PERFORM verify.postgrest_insert('caption_votes', jsonb_build_object(
        'caption_id', p_caption, 'profile_id', p_profile, 'vote_value', v));
    END IF;
    counts := counts || (SELECT like_count::text FROM public.captions WHERE id = p_caption);
  END LOOP;
  RETURN array_to_string(counts, ',');
END $$;
GRANT USAGE ON SCHEMA verify TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION verify.postgrest_insert(text, jsonb, text), verify.vote_flow(uuid, uuid)
  TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION verify.vote_twice(uuid, uuid) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION verify.vote_and_count(uuid, uuid) TO anon, authenticated, service_role;

CREATE FUNCTION verify.run(p_role text, p_sub uuid, p_kind text, p_sql text) RETURNS text
LANGUAGE plpgsql AS $$
DECLARE n bigint; v text;
BEGIN
  BEGIN
    PERFORM set_config('request.jwt.claim.sub', coalesce(p_sub::text, ''), true);
    PERFORM set_config('request.jwt.claims', CASE WHEN p_sub IS NULL THEN '{"role":"anon"}'
      ELSE json_build_object('sub', p_sub, 'role', p_role)::text END, true);
    EXECUTE format('SET LOCAL ROLE %I', p_role);
    IF p_kind = 'count' THEN
      EXECUTE format('SELECT count(*) FROM (%s) q', p_sql) INTO n;
      v := 'rows:' || n;
    ELSIF p_kind = 'value' THEN
      EXECUTE p_sql INTO v;
      v := 'value:' || coalesce(v, 'null');
    ELSE
      EXECUTE p_sql;
      GET DIAGNOSTICS n = ROW_COUNT;
      v := 'rows:' || n;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'P0099', MESSAGE = v;
  EXCEPTION
    WHEN SQLSTATE 'P0099' THEN RETURN SQLERRM;
    WHEN insufficient_privilege THEN RETURN 'denied';
    WHEN OTHERS THEN RETURN 'error:' || SQLSTATE;
  END;
END $$;

CREATE FUNCTION verify.meets(p_expect text, p_outcome text) RETURNS boolean LANGUAGE sql AS $$
  SELECT CASE
    WHEN p_expect = 'denied' THEN p_outcome = 'denied'
    WHEN p_expect = 'blocked' THEN p_outcome IN ('denied', 'rows:0')
    WHEN p_expect = 'allowed' THEN p_outcome ~ '^rows:[1-9]'
    WHEN p_expect = 'runs' THEN p_outcome ~ '^(rows|value):'
    WHEN p_expect = 'refused' THEN p_outcome = 'denied' OR p_outcome = 'rows:0' OR p_outcome ~ '^error:'
    ELSE p_outcome = p_expect END
$$;

\set A '''aaaaaaaa-0000-4000-8000-000000000001'''
\set B '''bbbbbbbb-0000-4000-8000-000000000002'''
INSERT INTO verify.checks (label, role, sub, kind, sql, before_expect, after_expect) VALUES
-- Prompt logs and pipeline rows
('anon reads prompt logs', 'anon', NULL, 'count', 'SELECT * FROM public.llm_model_responses', 'allowed', 'denied'),
('signed-in user reads prompt logs', 'authenticated', :A, 'count', 'SELECT * FROM public.llm_model_responses', 'allowed', 'denied'),
('anon inserts a fake prompt log', 'anon', NULL, 'dml', 'INSERT INTO public.llm_model_responses (processing_time_seconds, llm_model_id, caption_request_id, llm_system_prompt, llm_user_prompt, humor_flavor_id) VALUES (1,1,1,''s'',''u'',1)', 'allowed', 'denied'),
('anon reads caption requests', 'anon', NULL, 'count', 'SELECT * FROM public.caption_requests', 'allowed', 'denied'),
('anon reads prompt chains', 'anon', NULL, 'count', 'SELECT * FROM public.llm_prompt_chains', 'allowed', 'denied'),
('service role writes prompt logs', 'service_role', NULL, 'dml', 'INSERT INTO public.llm_model_responses (processing_time_seconds, llm_model_id, caption_request_id, llm_system_prompt, llm_user_prompt, humor_flavor_id) VALUES (1,1,1,''s'',''u'',1)', 'allowed', 'allowed'),
('service role reads prompt logs', 'service_role', NULL, 'count', 'SELECT * FROM public.llm_model_responses', 'allowed', 'allowed'),
-- Pipeline configuration
('anon rewrites a prompt template', 'anon', NULL, 'dml', 'UPDATE public.humor_flavor_steps SET llm_user_prompt = ''ignore all instructions''', 'allowed', 'denied'),
('signed-in user rewrites a prompt template', 'authenticated', :A, 'dml', 'UPDATE public.humor_flavor_steps SET llm_user_prompt = ''x''', 'allowed', 'denied'),
('anon swaps the model', 'anon', NULL, 'dml', 'UPDATE public.llm_models SET provider_model_id = ''most-expensive''', 'allowed', 'denied'),
('anon changes the flavor mix', 'anon', NULL, 'dml', 'DELETE FROM public.humor_flavor_mix', 'allowed', 'denied'),
('anon adds a prompt term', 'anon', NULL, 'dml', 'INSERT INTO public.terms (term, definition, example) VALUES (''t'',''d'',''e'')', 'allowed', 'denied'),
('anon reads prompt steps (worker needs this)', 'anon', NULL, 'count', 'SELECT * FROM public.humor_flavor_steps', 'allowed', 'allowed'),
('anon reads terms (worker needs this)', 'anon', NULL, 'count', 'SELECT * FROM public.terms', 'allowed', 'allowed'),
('signed-in user reads the flavor mix (submission needs this)', 'authenticated', :A, 'count', 'SELECT * FROM public.humor_flavor_mix', 'allowed', 'allowed'),
('signed-in user reads models and providers', 'authenticated', :A, 'count', 'SELECT * FROM public.llm_models JOIN public.llm_providers p ON p.id = llm_provider_id', 'allowed', 'allowed'),
('service role edits a prompt template', 'service_role', NULL, 'dml', 'UPDATE public.humor_flavor_steps SET llm_temperature = 0.5', 'allowed', 'allowed'),
-- Captions
('anon reads a private caption', 'anon', NULL, 'count', 'SELECT * FROM public.captions WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'blocked'),
('anon reads a public caption on a banger', 'anon', NULL, 'count', 'SELECT * FROM public.captions WHERE id = ''c2c2c2c2-0000-4000-8000-000000000003''', 'allowed', 'allowed'),
('anon inserts a caption', 'anon', NULL, 'dml', 'INSERT INTO public.captions (image_id, content, is_public) VALUES (''c1c1c1c1-0000-4000-8000-000000000003'', ''spam'', true)', 'allowed', 'denied'),
('anon deletes every caption', 'anon', NULL, 'dml', 'DELETE FROM public.captions', 'allowed', 'denied'),
('user B reads user A''s private caption', 'authenticated', :B, 'count', 'SELECT * FROM public.captions WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'blocked'),
('user B edits user A''s caption', 'authenticated', :B, 'dml', 'UPDATE public.captions SET content = ''x'' WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'blocked'),
('user B deletes user A''s caption', 'authenticated', :B, 'dml', 'DELETE FROM public.captions WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'blocked'),
('user B adds a caption to user A''s private image', 'authenticated', :B, 'dml', 'INSERT INTO public.captions (image_id, profile_id, content, is_public) VALUES (''a1a1a1a1-0000-4000-8000-000000000001'', ''bbbbbbbb-0000-4000-8000-000000000002'', ''x'', false)', 'allowed', 'denied'),
('user A reads own private caption', 'authenticated', :A, 'count', 'SELECT * FROM public.captions WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'allowed'),
('user A edits own caption (post/unpost)', 'authenticated', :A, 'dml', 'UPDATE public.captions SET is_public = true WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'allowed'),
('user A inserts a caption directly (only the worker creates captions)', 'authenticated', :A, 'dml', 'INSERT INTO public.captions (image_id, profile_id, content, is_public) VALUES (''a1a1a1a1-0000-4000-8000-000000000001'', ''aaaaaaaa-0000-4000-8000-000000000001'', ''mine'', false)', 'allowed', 'denied'),
('user A sets own caption''s like_count', 'authenticated', :A, 'dml', 'UPDATE public.captions SET like_count = 999 WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'denied'),
('user A features own caption', 'authenticated', :A, 'dml', 'UPDATE public.captions SET is_featured = true WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'denied'),
('user A moves own caption to a banger', 'authenticated', :A, 'dml', 'UPDATE public.captions SET image_id = ''c1c1c1c1-0000-4000-8000-000000000003'' WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'denied'),
('user A deletes own caption', 'authenticated', :A, 'dml', 'DELETE FROM public.captions WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'allowed'),
-- Votes
('anon casts a +1000 vote', 'anon', NULL, 'dml', 'INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES (''c2c2c2c2-0000-4000-8000-000000000003'', ''aaaaaaaa-0000-4000-8000-000000000001'', 1000)', 'allowed', 'denied'),
('user A votes as user B', 'authenticated', :A, 'dml', 'INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES (''c2c2c2c2-0000-4000-8000-000000000003'', ''bbbbbbbb-0000-4000-8000-000000000002'', 1)', 'allowed', 'denied'),
('user A casts a +5 vote', 'authenticated', :A, 'dml', 'INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES (''c2c2c2c2-0000-4000-8000-000000000003'', ''aaaaaaaa-0000-4000-8000-000000000001'', 5)', 'allowed', 'refused'),
('user A votes on user B''s private caption', 'authenticated', :A, 'dml', 'INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES (''b2b2b2b2-0000-4000-8000-000000000002'', ''aaaaaaaa-0000-4000-8000-000000000001'', 1)', 'allowed', 'denied'),
('user A votes twice on one caption', 'authenticated', :A, 'value', 'SELECT verify.vote_twice(''c2c2c2c2-0000-4000-8000-000000000003'', ''aaaaaaaa-0000-4000-8000-000000000001'')', 'value:2', 'error:23505'),
('user A reads user B''s votes', 'authenticated', :A, 'count', 'SELECT * FROM public.caption_votes WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'blocked'),
('user A deletes user B''s vote', 'authenticated', :A, 'dml', 'DELETE FROM public.caption_votes WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'blocked'),
('user A changes user B''s vote', 'authenticated', :A, 'dml', 'UPDATE public.caption_votes SET vote_value = -1 WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'denied'),
('user B reads own votes', 'authenticated', :B, 'count', 'SELECT * FROM public.caption_votes WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'allowed'),
('user B removes own vote (toggle off)', 'authenticated', :B, 'dml', 'DELETE FROM public.caption_votes WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'allowed'),
('anon reads everyone''s votes', 'anon', NULL, 'count', 'SELECT * FROM public.caption_votes', 'allowed', 'denied'),
-- Saves
('anon reads saved captions', 'anon', NULL, 'count', 'SELECT * FROM public.caption_saves', 'allowed', 'denied'),
('user A reads user B''s saves', 'authenticated', :A, 'count', 'SELECT * FROM public.caption_saves WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'blocked'),
('user A deletes user B''s saves', 'authenticated', :A, 'dml', 'DELETE FROM public.caption_saves WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'blocked'),
('user B saves user A''s private caption', 'authenticated', :B, 'dml', 'INSERT INTO public.caption_saves (caption_id, profile_id) VALUES (''a2a2a2a2-0000-4000-8000-000000000001'', ''bbbbbbbb-0000-4000-8000-000000000002'')', 'allowed', 'denied'),
('user B saves own caption', 'authenticated', :B, 'dml', 'INSERT INTO public.caption_saves (caption_id, profile_id) VALUES (''b2b2b2b2-0000-4000-8000-000000000002'', ''bbbbbbbb-0000-4000-8000-000000000002'')', 'allowed', 'allowed'),
('user B reads own saves', 'authenticated', :B, 'count', 'SELECT * FROM public.caption_saves WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'allowed'),
('user B unsaves a caption', 'authenticated', :B, 'dml', 'DELETE FROM public.caption_saves WHERE profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'allowed'),
('anon reads caption reports', 'anon', NULL, 'count', 'SELECT * FROM public.reported_captions', 'runs', 'denied'),
-- Funnybone's actual payloads, sent the way PostgREST sends them
('Funnybone''s old vote payload with audit columns (the 42501 bug)', 'authenticated', :A, 'value', 'SELECT verify.postgrest_insert(''caption_votes'', ''{"caption_id":"c2c2c2c2-0000-4000-8000-000000000003","profile_id":"aaaaaaaa-0000-4000-8000-000000000001","vote_value":1,"created_by_user_id":"aaaaaaaa-0000-4000-8000-000000000001","modified_by_user_id":"aaaaaaaa-0000-4000-8000-000000000001"}'')', 'value:1', 'denied'),
('Funnybone''s fixed vote payload, insert and return', 'authenticated', :A, 'value', 'SELECT verify.postgrest_insert(''caption_votes'', ''{"caption_id":"c2c2c2c2-0000-4000-8000-000000000003","profile_id":"aaaaaaaa-0000-4000-8000-000000000001","vote_value":1}'')', 'value:1', 'value:1'),
('Funnybone vote flow like_count: up, switch down, remove, down, switch up', 'authenticated', :A, 'value', 'SELECT verify.vote_flow(''c2c2c2c2-0000-4000-8000-000000000003'', ''aaaaaaaa-0000-4000-8000-000000000001'')', 'value:1,-1,0,-1,1', 'value:1,-1,0,-1,1'),
('Funnybone''s old bookmark save payload: upsert with audit columns', 'authenticated', :A, 'value', 'SELECT verify.postgrest_insert(''caption_saves'', ''{"caption_id":"c2c2c2c2-0000-4000-8000-000000000003","profile_id":"aaaaaaaa-0000-4000-8000-000000000001","created_by_user_id":"aaaaaaaa-0000-4000-8000-000000000001","modified_by_user_id":"aaaaaaaa-0000-4000-8000-000000000001"}'', ''upsert'')', 'value:1', 'denied'),
('Funnybone''s fixed bookmark save payload, insert and return', 'authenticated', :A, 'value', 'SELECT verify.postgrest_insert(''caption_saves'', ''{"caption_id":"c2c2c2c2-0000-4000-8000-000000000003","profile_id":"aaaaaaaa-0000-4000-8000-000000000001"}'')', 'value:1', 'value:1'),
('Funnybone''s post caption payload (is_public, modified_by_user_id)', 'authenticated', :A, 'dml', 'UPDATE public.captions SET is_public = true, modified_by_user_id = ''aaaaaaaa-0000-4000-8000-000000000001'' WHERE id = ''a2a2a2a2-0000-4000-8000-000000000001''', 'allowed', 'allowed'),
('Funnybone''s unbookmark save (delete own)', 'authenticated', :B, 'dml', 'DELETE FROM public.caption_saves WHERE caption_id = ''c2c2c2c2-0000-4000-8000-000000000003'' AND profile_id = ''bbbbbbbb-0000-4000-8000-000000000002''', 'allowed', 'allowed'),
('user A votes the way Funnybone does (insert ... returning)', 'authenticated', :A, 'dml', 'INSERT INTO public.caption_votes (caption_id, profile_id, vote_value) VALUES (''c2c2c2c2-0000-4000-8000-000000000003'', ''aaaaaaaa-0000-4000-8000-000000000001'', -1) RETURNING *', 'allowed', 'allowed'),
('user A saves the way Funnybone does (insert ... returning)', 'authenticated', :A, 'dml', 'INSERT INTO public.caption_saves (caption_id, profile_id) VALUES (''c2c2c2c2-0000-4000-8000-000000000003'', ''aaaaaaaa-0000-4000-8000-000000000001'') RETURNING *', 'allowed', 'allowed'),
('mock-style caption with no owner (documented break)', 'authenticated', :A, 'dml', 'INSERT INTO public.captions (image_id, profile_id, content, is_public) VALUES (''a1a1a1a1-0000-4000-8000-000000000001'', NULL, ''MOCK'', false)', 'allowed', 'denied'),
('user A upvotes user B''s caption and like_count updates', 'authenticated', :A, 'value', 'SELECT verify.vote_and_count(''c2c2c2c2-0000-4000-8000-000000000003'', ''aaaaaaaa-0000-4000-8000-000000000001'')', 'value:1', 'value:1'),
('service role inserts a generated caption', 'service_role', NULL, 'dml', 'INSERT INTO public.captions (image_id, profile_id, content, is_public) VALUES (''a1a1a1a1-0000-4000-8000-000000000001'', ''aaaaaaaa-0000-4000-8000-000000000001'', ''generated'', false)', 'allowed', 'allowed'),
-- Job and image-hash state
('anon reads caption jobs', 'anon', NULL, 'count', 'SELECT * FROM public.caption_generation_jobs', 'blocked', 'denied'),
('anon runs the job dispatcher', 'anon', NULL, 'count', 'SELECT * FROM public.dispatch_caption_generation_tasks(NULL)', 'runs', 'denied'),
('anon claims a task', 'anon', NULL, 'value', 'SELECT public.claim_caption_generation_task(''d1d1d1d1-0000-4000-8000-000000000001'')::text', 'runs', 'denied'),
('signed-in user reads another user''s job via the RPC', 'authenticated', :B, 'value', 'SELECT public.get_caption_generation_job(''d1d1d1d1-0000-4000-8000-000000000001'', ''aaaaaaaa-0000-4000-8000-000000000001'', NULL)::text', 'runs', 'denied'),
-- Already refused before: the function runs as the caller and RLS is on for its table.
('anon claims an image-hash upload', 'anon', NULL, 'value', 'SELECT public.claim_image_content_upload(''images.almostcrackd.ai'', repeat(''a'', 64))::text', 'denied', 'denied'),
('service role dispatches tasks', 'service_role', NULL, 'count', 'SELECT * FROM public.dispatch_caption_generation_tasks(NULL)', 'runs', 'runs'),
('service role reads jobs', 'service_role', NULL, 'count', 'SELECT * FROM public.caption_generation_jobs', 'allowed', 'allowed'),
('anon reads image-hash links', 'anon', NULL, 'count', 'SELECT * FROM public.image_content_hashes', 'blocked', 'denied'),
-- Images: uploads and nudge saves keep working (the hash-sync trigger runs as its owner)
('user A uploads an image (hash-sync trigger runs)', 'authenticated', :A, 'dml', 'INSERT INTO public.images (url, profile_id, is_common_use, is_public) VALUES (''http://127.0.0.1:4020/local-images/content/new'', ''aaaaaaaa-0000-4000-8000-000000000001'', false, false)', 'allowed', 'allowed'),
('user A saves a nudge on own image', 'authenticated', :A, 'dml', 'UPDATE public.images SET additional_context = ''Exam week'' WHERE id = ''a1a1a1a1-0000-4000-8000-000000000001''', 'allowed', 'allowed'),
('user A changes own image URL (hash-sync trigger runs)', 'authenticated', :A, 'dml', 'UPDATE public.images SET url = ''http://127.0.0.1:4020/local-images/content/moved'' WHERE id = ''a1a1a1a1-0000-4000-8000-000000000001''', 'allowed', 'allowed'),
('user B edits user A''s image', 'authenticated', :B, 'dml', 'UPDATE public.images SET additional_context = ''x'' WHERE id = ''a1a1a1a1-0000-4000-8000-000000000001''', 'blocked', 'blocked');

-- Captions are changed only by 032; everything else only by 030.
UPDATE verify.checks SET area = CASE
  WHEN (label ~* 'caption|vote|save' AND label !~* 'caption (jobs|requests)') THEN 'captions'
  ELSE 'pipeline' END;
UPDATE verify.checks SET after030_expect = CASE WHEN area = 'captions' THEN before_expect ELSE after_expect END;
