-- READ-ONLY verification after 033.
SELECT m.id AS llm_model_id, m.name, m.provider_model_id, p.name AS provider, m.is_temperature_supported,
  (SELECT last_value FROM public.caption_generation_models_id_seq) >= (SELECT max(id) FROM public.llm_models) AS sequence_ok
FROM public.llm_models m JOIN public.llm_providers p ON p.id = m.llm_provider_id
WHERE m.provider_model_id IN ('gemini-2.5-flash', 'gemini-3.8-flash') ORDER BY m.id;
