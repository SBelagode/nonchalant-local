-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Prompt-chain history pages order by creation time.
CREATE INDEX IF NOT EXISTS llm_prompt_chains_created_datetime_idx
  ON public.llm_prompt_chains (created_datetime_utc DESC);
