-- Migration: Create nonchalant API logging tables
-- Description: Mirrors the Student Brain API logging shape for nonchalant.

CREATE TABLE IF NOT EXISTS public.nonchalant_api_http_methods (
  id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  method text NOT NULL UNIQUE,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.nonchalant_api_endpoints (
  id smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  endpoint text NOT NULL UNIQUE,
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.nonchalant_api_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  auth_client_id smallint NOT NULL REFERENCES public.auth_clients(id),
  user_id uuid NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  request_body jsonb NULL,
  response_body jsonb NULL,
  api_endpoint_id smallint NOT NULL REFERENCES public.nonchalant_api_endpoints(id),
  api_http_method_id smallint NOT NULL REFERENCES public.nonchalant_api_http_methods(id)
);

CREATE INDEX IF NOT EXISTS nonchalant_api_logs_created_at_idx
ON public.nonchalant_api_logs USING btree (created_at);

CREATE INDEX IF NOT EXISTS nonchalant_api_logs_api_endpoint_id_idx
ON public.nonchalant_api_logs USING btree (api_endpoint_id);

CREATE INDEX IF NOT EXISTS nonchalant_api_logs_api_http_method_id_idx
ON public.nonchalant_api_logs USING btree (api_http_method_id);

ALTER TABLE public.nonchalant_api_http_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nonchalant_api_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.nonchalant_api_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Superadmins can read nonchalant api http methods"
ON public.nonchalant_api_http_methods;

CREATE POLICY "Superadmins can read nonchalant api http methods"
ON public.nonchalant_api_http_methods
FOR SELECT
TO authenticated
USING (
  COALESCE(((auth.jwt() ->> 'is_anonymous'::text))::boolean, false) IS FALSE
  AND (SELECT is_superadmin(auth.uid()))
);

DROP POLICY IF EXISTS "Superadmins can read nonchalant api endpoints"
ON public.nonchalant_api_endpoints;

CREATE POLICY "Superadmins can read nonchalant api endpoints"
ON public.nonchalant_api_endpoints
FOR SELECT
TO authenticated
USING (
  COALESCE(((auth.jwt() ->> 'is_anonymous'::text))::boolean, false) IS FALSE
  AND (SELECT is_superadmin(auth.uid()))
);

DROP POLICY IF EXISTS "Superadmins can read nonchalant api logs"
ON public.nonchalant_api_logs;

CREATE POLICY "Superadmins can read nonchalant api logs"
ON public.nonchalant_api_logs
FOR SELECT
TO authenticated
USING (
  COALESCE(((auth.jwt() ->> 'is_anonymous'::text))::boolean, false) IS FALSE
  AND (SELECT is_superadmin(auth.uid()))
);

REVOKE ALL ON TABLE public.nonchalant_api_http_methods FROM anon, authenticated;
REVOKE ALL ON TABLE public.nonchalant_api_endpoints FROM anon, authenticated;
REVOKE ALL ON TABLE public.nonchalant_api_logs FROM anon, authenticated;

GRANT SELECT ON TABLE public.nonchalant_api_http_methods TO authenticated;
GRANT SELECT ON TABLE public.nonchalant_api_endpoints TO authenticated;
GRANT SELECT ON TABLE public.nonchalant_api_logs TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.nonchalant_api_http_methods TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.nonchalant_api_endpoints TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.nonchalant_api_logs TO service_role;

GRANT USAGE, SELECT ON SEQUENCE public.nonchalant_api_http_methods_id_seq TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.nonchalant_api_endpoints_id_seq TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.nonchalant_api_logs_id_seq TO service_role;

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM cron.job
    WHERE jobname = 'nonchalant_api_logs_purge_7d'
  ) THEN
    PERFORM cron.unschedule('nonchalant_api_logs_purge_7d');
  END IF;

  PERFORM cron.schedule(
    'nonchalant_api_logs_purge_7d',
    '0 3 * * *',
    $cron$DELETE FROM public.nonchalant_api_logs WHERE created_at < now() - interval '7 days'$cron$
  );
END
$$;

COMMENT ON TABLE public.nonchalant_api_http_methods IS
  'HTTP methods observed by nonchalant API logging.';
COMMENT ON TABLE public.nonchalant_api_endpoints IS
  'API endpoint paths observed by nonchalant API logging.';
COMMENT ON TABLE public.nonchalant_api_logs IS
  'Nonchalant API request/response logs retained for 7 days.';
