-- Migration: Create api_clients table
-- Description: Stores machine clients used by the client credentials flow.
--              Client secrets must be hashed before they are stored here.

CREATE TABLE public.api_clients (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  client_id TEXT NOT NULL UNIQUE,
  client_secret_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_datetime_utc TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  modified_datetime_utc TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),

  CONSTRAINT api_clients_client_id_not_blank
    CHECK (length(trim(client_id)) > 0),
  CONSTRAINT api_clients_client_secret_hash_not_blank
    CHECK (length(trim(client_secret_hash)) > 0),
  CONSTRAINT api_clients_display_name_not_blank
    CHECK (length(trim(display_name)) > 0)
);

CREATE FUNCTION public.set_api_clients_modified_datetime_utc()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.modified_datetime_utc = NOW();
  RETURN NEW;
END;
$$;

CREATE TRIGGER set_api_clients_modified_datetime_utc
BEFORE UPDATE ON public.api_clients
FOR EACH ROW
EXECUTE FUNCTION public.set_api_clients_modified_datetime_utc();

ALTER TABLE public.api_clients ENABLE ROW LEVEL SECURITY;

-- The token endpoint accesses this table with the service-role client.
-- Browser/user JWTs must never be able to read credential hashes.
REVOKE ALL ON TABLE public.api_clients FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.api_clients TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.api_clients_id_seq TO service_role;

COMMENT ON TABLE public.api_clients IS
  'Machine clients authorized to exchange client credentials for short-lived API tokens.';
COMMENT ON COLUMN public.api_clients.client_secret_hash IS
  'One-way hash of the client secret; plaintext secrets must never be stored.';
