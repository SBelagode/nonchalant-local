-- PROPOSED MIGRATION. NOT APPLIED. Data only, no schema or policy change.
--
-- Why: Google returns 404 for gemini-2.5-flash ("no longer available to new users"), which flavor
-- 99 (step 154) and flavor 102 (step 163) use. The local API can run gemini-3.8-flash instead via
-- LOCAL_MODEL_OVERRIDES=gemini-2.5-flash=gemini-3.8-flash, without touching prompts, flavors or
-- steps. llm_model_responses records only llm_model_id, so the replacement needs its own
-- llm_models row; otherwise results would be recorded as gemini-2.5-flash, which never ran.
-- (No migration is needed if you choose gemini-3.5-flash instead: it already has row 19.)
--
-- The model id sequence was restored at 15 but rows up to 19 exist, so the next default id would
-- collide. The sequence is moved past the highest existing id first. Idempotent.
BEGIN;

SELECT setval(pg_get_serial_sequence('public.llm_models', 'id'),
  greatest((SELECT max(id) FROM public.llm_models),
    (SELECT last_value FROM public.caption_generation_models_id_seq)), true);

-- Copies the provider, temperature support and audit owner of the gemini-2.5-flash row.
INSERT INTO public.llm_models (name, llm_provider_id, provider_model_id, is_temperature_supported,
  created_by_user_id, modified_by_user_id)
SELECT 'Gemini 3.8 Flash', m.llm_provider_id, 'gemini-3.8-flash', m.is_temperature_supported,
  m.created_by_user_id, m.created_by_user_id
FROM public.llm_models m
WHERE m.provider_model_id = 'gemini-2.5-flash'
  AND NOT EXISTS (SELECT 1 FROM public.llm_models x
    WHERE x.provider_model_id = 'gemini-3.8-flash' AND x.llm_provider_id = m.llm_provider_id)
ORDER BY m.id
LIMIT 1;

COMMIT;
