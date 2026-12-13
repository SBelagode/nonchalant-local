import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getLlmModelResponse(llmModelResponseId: string) {
	const { data, error } = await supabaseClient
		.from("llm_model_responses")
		.select()
		.eq("id", llmModelResponseId)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string =
			"LLM Model Response not found with " + "llmModelResponseId " + llmModelResponseId;

		throw new Error(message);
	}

	return data;
}
