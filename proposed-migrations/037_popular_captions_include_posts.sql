-- PROPOSED MIGRATION. NOT APPLIED. Requires 036. Adds one read-only function; no tables, no data
-- changes, no policy or grant on image rows. 036 (including the Newest feed) is left untouched.
--
-- public.get_popular_captions(p_period, p_limit) serves Funnybone's popular views (Past Week,
-- Past Month, Past Year, All Time). It returns the union of exactly two groups, each of which
-- is already readable by everyone, so nothing new becomes visible:
--   * Deliberately posted captions (036: is_public AND posted_at IS NOT NULL), with any number of
--     likes. Their time window uses posted_at.
--   * Historical popular captions, as before: public captions on public images with at least
--     one like. Their time window uses created_datetime_utc, as before.
-- A public caption on a private image that was never posted (the imported legacy records) is in
-- neither group. Ranking: likes, then the caption's time (posted_at when posted, otherwise
-- creation time), newest first, then id, so equal rows always come back in the same order.
-- It returns only feed fields, never images.additional_context or other image data.
BEGIN;

CREATE FUNCTION public.get_popular_captions(p_period text DEFAULT 'all', p_limit integer DEFAULT 100)
RETURNS TABLE (
  caption_id uuid,
  content text,
  like_count bigint,
  ranked_at timestamp with time zone,
  image_id uuid,
  image_url text,
  is_common_use boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_since timestamp with time zone;
BEGIN
  v_since := CASE p_period
    WHEN 'week' THEN now() - interval '7 days'
    WHEN 'past30' THEN now() - interval '30 days'
    WHEN 'year' THEN now() - interval '1 year'
    WHEN 'all' THEN NULL
    ELSE NULL END;
  IF p_period IS NULL OR p_period NOT IN ('week', 'past30', 'year', 'all') THEN
    RAISE EXCEPTION 'invalid_period' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT f.id, f.content, f.like_count, f.ranked_at, f.image_id, f.url, f.is_common_use
  FROM (
    SELECT c.id, c.content::text AS content, c.like_count, i.id AS image_id, i.url::text AS url,
      coalesce(i.is_common_use, false) AS is_common_use,
      CASE WHEN c.posted_at IS NOT NULL THEN c.posted_at ELSE c.created_datetime_utc END AS ranked_at
    FROM public.captions c
    JOIN public.images i ON i.id = c.image_id
    WHERE c.is_public
      AND (c.posted_at IS NOT NULL OR (i.is_public AND c.like_count > 0))
  ) f
  WHERE v_since IS NULL OR f.ranked_at >= v_since
  ORDER BY f.like_count DESC, f.ranked_at DESC, f.id DESC
  LIMIT least(greatest(coalesce(p_limit, 100), 1), 100);
END;
$$;

REVOKE ALL ON FUNCTION public.get_popular_captions(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_popular_captions(text, integer) TO anon, authenticated;

COMMIT;
