-- Allows machine clients from api_clients to create caption pipeline rows without
-- pretending to be profiles/users.

ALTER TABLE public.caption_requests
  ADD COLUMN IF NOT EXISTS created_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ADD COLUMN IF NOT EXISTS modified_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ALTER COLUMN profile_id DROP NOT NULL,
  ALTER COLUMN created_by_user_id DROP NOT NULL,
  ALTER COLUMN modified_by_user_id DROP NOT NULL;

ALTER TABLE public.captions
  ADD COLUMN IF NOT EXISTS created_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ADD COLUMN IF NOT EXISTS modified_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ALTER COLUMN profile_id DROP NOT NULL,
  ALTER COLUMN created_by_user_id DROP NOT NULL,
  ALTER COLUMN modified_by_user_id DROP NOT NULL;

ALTER TABLE public.llm_prompt_chains
  ADD COLUMN IF NOT EXISTS created_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ADD COLUMN IF NOT EXISTS modified_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ALTER COLUMN created_by_user_id DROP NOT NULL,
  ALTER COLUMN modified_by_user_id DROP NOT NULL;

ALTER TABLE public.llm_model_responses
  ADD COLUMN IF NOT EXISTS created_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ADD COLUMN IF NOT EXISTS modified_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ALTER COLUMN profile_id DROP NOT NULL,
  ALTER COLUMN created_by_user_id DROP NOT NULL,
  ALTER COLUMN modified_by_user_id DROP NOT NULL;

ALTER TABLE public.study_caption_mappings
  ADD COLUMN IF NOT EXISTS created_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ADD COLUMN IF NOT EXISTS modified_by_client_id TEXT REFERENCES public.api_clients(client_id),
  ALTER COLUMN created_by_user_id DROP NOT NULL,
  ALTER COLUMN modified_by_user_id DROP NOT NULL;
