-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Response history pages and recent response statistics.
CREATE INDEX IF NOT EXISTS llm_model_responses_created_datetime_idx
  ON public.llm_model_responses (created_datetime_utc DESC);

-- Prompt-chain details repeatedly scan all responses for a small result set.
CREATE INDEX IF NOT EXISTS llm_model_responses_llm_prompt_chain_id_idx
  ON public.llm_model_responses (llm_prompt_chain_id);

-- Flavor-filtered response history.
CREATE INDEX IF NOT EXISTS llm_model_responses_flavor_created_datetime_idx
  ON public.llm_model_responses (humor_flavor_id, created_datetime_utc DESC);

-- Caption request details embed responses ordered by flavor and creation time.
CREATE INDEX IF NOT EXISTS llm_model_responses_request_flavor_created_idx
  ON public.llm_model_responses (caption_request_id, humor_flavor_id, created_datetime_utc);

-- Slowest-response pages order by processing duration.
CREATE INDEX IF NOT EXISTS llm_model_responses_processing_time_idx
  ON public.llm_model_responses (processing_time_seconds DESC);
