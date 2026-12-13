-- Query-performance review on 2026-10-02, project <course-project-ref>.
-- Apply this file as one transaction (Supabase MCP apply_migration does this).
-- Keep each table's migration separate to release write locks between tables.
SET LOCAL lock_timeout = '1s';
SET LOCAL statement_timeout = '5s';

-- Generation and job snapshots read flavor steps in deterministic order.
CREATE INDEX IF NOT EXISTS humor_flavor_steps_flavor_order_id_idx
  ON public.humor_flavor_steps (humor_flavor_id, order_by, id);
