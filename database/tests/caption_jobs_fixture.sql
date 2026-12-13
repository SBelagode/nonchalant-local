-- Minimal existing-schema fixture. Tests run only in a fresh, disposable cluster.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
GRANT USAGE ON SCHEMA public TO service_role;
CREATE TABLE public.profiles (id UUID PRIMARY KEY);
CREATE TABLE public.auth_clients (client_id TEXT PRIMARY KEY);
CREATE TABLE public.images (id UUID PRIMARY KEY);
CREATE TABLE public.humor_flavors (id BIGINT PRIMARY KEY);
CREATE TABLE public.studies (id BIGINT PRIMARY KEY);
CREATE TABLE public.caption_requests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, image_id UUID REFERENCES images(id),
  profile_id UUID NOT NULL, created_by_user_id UUID NOT NULL, modified_by_user_id UUID NOT NULL
);
CREATE TABLE public.llm_prompt_chains (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, caption_request_id BIGINT REFERENCES caption_requests(id),
  created_by_user_id UUID NOT NULL, modified_by_user_id UUID NOT NULL
);
CREATE TABLE public.captions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), image_id UUID REFERENCES images(id), content TEXT,
  is_public BOOLEAN, profile_id UUID NOT NULL, humor_flavor_id BIGINT REFERENCES humor_flavors(id),
  caption_request_id BIGINT REFERENCES caption_requests(id), llm_prompt_chain_id BIGINT REFERENCES llm_prompt_chains(id),
  created_by_user_id UUID NOT NULL, modified_by_user_id UUID NOT NULL
);
CREATE TABLE public.study_caption_mappings (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, study_id BIGINT REFERENCES studies(id), caption_id UUID REFERENCES captions(id),
  created_by_user_id UUID NOT NULL, modified_by_user_id UUID NOT NULL
);
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO service_role;
INSERT INTO profiles VALUES ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002');
INSERT INTO auth_clients VALUES ('test-client');
INSERT INTO images VALUES ('00000000-0000-4000-8000-000000000003');
INSERT INTO humor_flavors VALUES (1);
INSERT INTO studies VALUES (1);
