-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Study pages filter mappings by study and order by creation time.
CREATE INDEX IF NOT EXISTS study_caption_mappings_study_created_datetime_idx
  ON public.study_caption_mappings (study_id, created_datetime_utc DESC);
