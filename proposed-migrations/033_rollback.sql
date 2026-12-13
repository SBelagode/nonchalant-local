-- ROLLBACK for 033. Removes the gemini-3.8-flash model row only if nothing refers to it.
-- Deleting a referenced row would cascade into llm_model_responses (generation history), so in
-- that case this refuses and changes nothing; keep the row and remove LOCAL_MODEL_OVERRIDES.
-- The sequence is left where it is (moving it back could reissue ids).
BEGIN;
DO $$
DECLARE v_id smallint;
BEGIN
  SELECT id INTO v_id FROM public.llm_models WHERE provider_model_id = 'gemini-3.8-flash';
  IF v_id IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.llm_model_responses WHERE llm_model_id = v_id)
    OR EXISTS (SELECT 1 FROM public.humor_flavor_steps WHERE llm_model_id = v_id) THEN
    RAISE EXCEPTION 'gemini-3.8-flash (llm_models.id %) is referenced by generation history or steps; not removed', v_id;
  END IF;
  DELETE FROM public.llm_models WHERE id = v_id;
END $$;
COMMIT;
