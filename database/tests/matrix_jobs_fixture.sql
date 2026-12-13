-- Minimal schema for a disposable local cluster. Never run against a project.
CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE profiles(id uuid PRIMARY KEY);
CREATE TABLE images(id uuid PRIMARY KEY);
CREATE TABLE humor_flavors(id bigint PRIMARY KEY);
CREATE TABLE study_image_sets(id bigint PRIMARY KEY);
CREATE TABLE humor_flavor_steps(id bigint PRIMARY KEY,humor_flavor_id bigint,llm_model_id bigint,llm_user_prompt text,llm_system_prompt text);
CREATE TABLE caption_requests(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,image_id uuid,profile_id uuid,created_by_user_id uuid NOT NULL,modified_by_user_id uuid NOT NULL);
CREATE TABLE llm_model_responses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),caption_request_id bigint,humor_flavor_id bigint,humor_flavor_step_id bigint,llm_model_id bigint,llm_system_prompt text,llm_user_prompt text,llm_model_response text,llm_temperature numeric,processing_time_seconds numeric,profile_id uuid,created_datetime_utc timestamptz DEFAULT now(),created_by_user_id uuid NOT NULL,modified_by_user_id uuid NOT NULL);
CREATE TABLE captions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),content text,image_id uuid,humor_flavor_id bigint,caption_request_id bigint,profile_id uuid,is_public boolean,created_by_user_id uuid NOT NULL,modified_by_user_id uuid NOT NULL);
CREATE TABLE image_reaction_profiles(image_id uuid,humor_flavor_id bigint,step_outputs jsonb,search_card jsonb,prompt_hash text,profile_id uuid,modified_datetime_utc timestamptz,PRIMARY KEY(image_id,humor_flavor_id));
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
INSERT INTO auth.users VALUES('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002');
INSERT INTO profiles SELECT id FROM auth.users;
INSERT INTO images VALUES('00000000-0000-4000-8000-000000000003');
INSERT INTO humor_flavors VALUES(1);
INSERT INTO humor_flavor_steps VALUES(1,1,1,'user','system');
