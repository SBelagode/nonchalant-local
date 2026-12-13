-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Image pages embed caption requests through an unindexed image_id join.
CREATE INDEX IF NOT EXISTS caption_requests_image_id_idx
  ON public.caption_requests (image_id);

-- Request history pages order by creation time.
CREATE INDEX IF NOT EXISTS caption_requests_created_datetime_idx
  ON public.caption_requests (created_datetime_utc DESC);
