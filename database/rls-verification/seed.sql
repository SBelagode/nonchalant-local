-- Production fills created_by/modified_by with a trigger from auth.uid(). Mirror that with a
-- default here (falling back to user A while seeding as postgres).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['profiles', 'caption_votes', 'caption_saves', 'humor_flavors', 'humor_flavor_steps',
    'humor_flavor_mix', 'llm_models', 'llm_providers', 'terms', 'caption_examples',
    'community_contexts', 'humor_flavor_step_types', 'llm_input_types', 'llm_output_types'] LOOP
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN created_by_user_id SET DEFAULT '
      'coalesce(auth.uid(), %L::uuid), ALTER COLUMN modified_by_user_id SET DEFAULT '
      'coalesce(auth.uid(), %L::uuid)', t, 'aaaaaaaa-0000-4000-8000-000000000001',
      'aaaaaaaa-0000-4000-8000-000000000001');
  END LOOP;
END $$;

-- Two users, a private image each, one shared banger, captions, pipeline config and a prompt log.
INSERT INTO auth.users (id) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001'), ('bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.profiles (id) VALUES
  ('aaaaaaaa-0000-4000-8000-000000000001'), ('bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.images (id, url, profile_id, is_common_use, is_public) VALUES
  ('a1a1a1a1-0000-4000-8000-000000000001', 'http://127.0.0.1:4020/local-images/content/a', 'aaaaaaaa-0000-4000-8000-000000000001', false, false),
  ('b1b1b1b1-0000-4000-8000-000000000002', 'http://127.0.0.1:4020/local-images/content/b', 'bbbbbbbb-0000-4000-8000-000000000002', false, false),
  ('c1c1c1c1-0000-4000-8000-000000000003', 'https://images.example/banger.jpg', 'bbbbbbbb-0000-4000-8000-000000000002', true, true);
INSERT INTO public.captions (id, image_id, profile_id, content, is_public, like_count) VALUES
  ('a2a2a2a2-0000-4000-8000-000000000001', 'a1a1a1a1-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', 'A private caption', false, 0),
  ('b2b2b2b2-0000-4000-8000-000000000002', 'b1b1b1b1-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 'B private caption', false, 0),
  ('c2c2c2c2-0000-4000-8000-000000000003', 'c1c1c1c1-0000-4000-8000-000000000003', 'bbbbbbbb-0000-4000-8000-000000000002', 'Public banger caption', true, 0);
INSERT INTO public.llm_providers (id, name) VALUES (1, 'OpenAI');
INSERT INTO public.llm_models (id, name, llm_provider_id, provider_model_id) VALUES (1, 'model', 1, 'gpt-4.1');
INSERT INTO public.humor_flavors (id, slug) VALUES (1, 'flavor');
INSERT INTO public.humor_flavor_step_types (id, slug, description) VALUES (1, 'general', 'general');
INSERT INTO public.llm_input_types (id, description, slug) VALUES (1, 'image and text', 'image-and-text');
INSERT INTO public.llm_output_types (id, description, slug) VALUES (1, 'string', 'string');
INSERT INTO public.humor_flavor_steps (id, humor_flavor_id, order_by, llm_input_type_id, llm_output_type_id,
  llm_model_id, humor_flavor_step_type_id, llm_system_prompt, llm_user_prompt)
  VALUES (1, 1, 1, 1, 1, 1, 1, 'system', 'Caption it. ${imageAdditionalContext}');
INSERT INTO public.humor_flavor_mix (humor_flavor_id, caption_count) VALUES (1, 1);
INSERT INTO public.terms (term, definition, example) VALUES ('term', 'definition', 'example');
INSERT INTO public.caption_requests (id, image_id, profile_id) VALUES (1, 'a1a1a1a1-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001');
INSERT INTO public.llm_prompt_chains (id, caption_request_id) VALUES (1, 1);
INSERT INTO public.llm_model_responses (processing_time_seconds, llm_model_id, caption_request_id,
  llm_system_prompt, llm_user_prompt, humor_flavor_id, llm_model_response)
  VALUES (1, 1, 1, 'system', 'PRIVATE rendered prompt with a nudge', 1, 'output');
-- User B has voted on and saved captions.
INSERT INTO public.caption_votes (caption_id, profile_id, vote_value, created_by_user_id, modified_by_user_id)
  VALUES ('b2b2b2b2-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002', 1,
    'bbbbbbbb-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.caption_saves (caption_id, profile_id)
  VALUES ('c2c2c2c2-0000-4000-8000-000000000003', 'bbbbbbbb-0000-4000-8000-000000000002');
INSERT INTO public.caption_generation_jobs (id, user_id, request) VALUES
  ('d1d1d1d1-0000-4000-8000-000000000001', 'aaaaaaaa-0000-4000-8000-000000000001', '{"imageId":"x"}');
-- The rows above used explicit IDs; move identity sequences past them.
SELECT setval(pg_get_serial_sequence('public.' || t, 'id'), 1000)
  FROM unnest(ARRAY['caption_requests', 'llm_prompt_chains', 'llm_providers', 'llm_models',
    'humor_flavors', 'humor_flavor_steps', 'humor_flavor_step_types', 'llm_input_types',
    'llm_output_types']) AS t
  WHERE pg_get_serial_sequence('public.' || t, 'id') IS NOT NULL;
