-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Vote history pages and date-range filtering.
CREATE INDEX IF NOT EXISTS caption_votes_created_datetime_id_idx
  ON public.caption_votes (created_datetime_utc, id);
