-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Newest-image pages and date-filtered image queries.
CREATE INDEX IF NOT EXISTS images_created_datetime_idx
  ON public.images (created_datetime_utc DESC);
