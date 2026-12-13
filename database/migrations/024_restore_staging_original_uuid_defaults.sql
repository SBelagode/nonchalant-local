-- Restore the exact original UUID default function references after migration 023.
-- The table dump omits pg_catalog qualification; the restore search_path resolved
-- unqualified gen_random_uuid to the extensions function instead of the built-in.
-- This changes no existing row values. Staging project: <course-project-ref>.
BEGIN;
SET LOCAL lock_timeout='2s';
SET LOCAL statement_timeout='15s';
DO $staging_guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations
                 WHERE version='20261003231123' AND name='restore_staging_tables_columns_views')
     OR EXISTS (SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261003162129') THEN
    RAISE EXCEPTION 'Expected staging restoration history; refusing a different database';
  END IF;
END;
$staging_guard$;
ALTER TABLE public.experiment_findings ALTER COLUMN id SET DEFAULT pg_catalog.gen_random_uuid();
ALTER TABLE public.experiments ALTER COLUMN id SET DEFAULT pg_catalog.gen_random_uuid();
ALTER TABLE public.sidechat_clusterings ALTER COLUMN id SET DEFAULT pg_catalog.gen_random_uuid();
NOTIFY pgrst,'reload schema';
COMMIT;
