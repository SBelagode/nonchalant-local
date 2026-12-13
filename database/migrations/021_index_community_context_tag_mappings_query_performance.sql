-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Nested context-tag reads have accumulated over four million sequential scans.
CREATE INDEX IF NOT EXISTS community_context_tag_mappings_context_id_idx
  ON public.community_context_tag_mappings (community_context_id);
