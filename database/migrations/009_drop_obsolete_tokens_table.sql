-- Migration: Drop obsolete tokens table
-- Description: Removes the pre-auth_tokens machine token table after auth_tokens became the source of truth.

DROP TABLE IF EXISTS public.tokens;
