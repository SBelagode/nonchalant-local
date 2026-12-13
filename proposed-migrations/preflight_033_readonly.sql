-- READ-ONLY preflight for 033. Every row should say ok (the sequence row may say "will fix").
WITH checks(name, expected, actual) AS (
  SELECT 'gemini-2.5-flash row exists (Google)', '1', (SELECT count(*)::text FROM public.llm_models m
      JOIN public.llm_providers p ON p.id = m.llm_provider_id WHERE m.provider_model_id = 'gemini-2.5-flash' AND p.name = 'Google')
  UNION ALL SELECT 'no gemini-3.8-flash row yet', '0', (SELECT count(*)::text FROM public.llm_models WHERE provider_model_id = 'gemini-3.8-flash')
  UNION ALL SELECT 'steps using gemini-2.5-flash (expected 154, 163)', '154,163', (SELECT string_agg(s.id::text, ',' ORDER BY s.id)
      FROM public.humor_flavor_steps s JOIN public.llm_models m ON m.id = s.llm_model_id
      WHERE m.provider_model_id = 'gemini-2.5-flash' AND s.humor_flavor_id IN (SELECT humor_flavor_id FROM public.humor_flavor_mix))
  UNION ALL SELECT 'model id sequence is past the highest id', 'true',
    ((SELECT last_value FROM public.caption_generation_models_id_seq) >= (SELECT max(id) FROM public.llm_models))::text
)
SELECT name AS check, expected, actual,
  CASE WHEN actual = expected THEN 'ok'
    WHEN name LIKE 'model id sequence%' THEN 'will fix (033 moves the sequence first)'
    ELSE 'MISMATCH' END AS result
FROM checks ORDER BY name;
