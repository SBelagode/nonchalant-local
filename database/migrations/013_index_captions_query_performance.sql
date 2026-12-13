-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Repeated flavor counts and lookups: 44,539 authenticated calls averaging 516.79 ms.
CREATE INDEX IF NOT EXISTS captions_humor_flavor_id_idx
  ON public.captions (humor_flavor_id);

-- Profile caption counts: 4,531 calls averaging 117.02 ms.
CREATE INDEX IF NOT EXISTS captions_profile_id_idx
  ON public.captions (profile_id);

-- Caption timelines, date filters, and ascending scans of nonempty captions.
CREATE INDEX IF NOT EXISTS captions_created_datetime_id_idx
  ON public.captions (created_datetime_utc DESC, id DESC);

-- Leaderboard order differs from the existing (like_count DESC, id ASC) index.
CREATE INDEX IF NOT EXISTS captions_like_count_id_desc_idx
  ON public.captions (like_count DESC NULLS LAST, id DESC);

-- Featured-caption counts currently scan the whole table for 18 featured rows.
CREATE INDEX IF NOT EXISTS captions_featured_created_datetime_idx
  ON public.captions (created_datetime_utc DESC) WHERE is_featured = true;
