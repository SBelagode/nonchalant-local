-- Runs in a disposable local database only.
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE ROLE service_role BYPASSRLS;
GRANT USAGE ON SCHEMA public TO service_role;
CREATE TABLE public.profiles (id UUID PRIMARY KEY);
CREATE TABLE public.humor_flavors (id BIGINT PRIMARY KEY);
CREATE TABLE public.images (
  id UUID PRIMARY KEY, url TEXT, profile_id UUID REFERENCES profiles(id),
  is_public BOOLEAN, is_common_use BOOLEAN, created_by_user_id UUID, modified_by_user_id UUID,
  modified_datetime_utc TIMESTAMPTZ, created_by_client_id TEXT
);
CREATE TABLE public.captions (
  id UUID PRIMARY KEY, image_id UUID REFERENCES images(id) ON DELETE CASCADE, content TEXT NOT NULL,
  is_public BOOLEAN, profile_id UUID NOT NULL REFERENCES profiles(id),
  humor_flavor_id BIGINT REFERENCES humor_flavors(id), metadata JSONB,
  created_by_user_id UUID NOT NULL, modified_by_user_id UUID NOT NULL
);
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
INSERT INTO profiles VALUES ('00000000-0000-4000-8000-000000000001'), ('00000000-0000-4000-8000-000000000002');
INSERT INTO humor_flavors VALUES (7);
