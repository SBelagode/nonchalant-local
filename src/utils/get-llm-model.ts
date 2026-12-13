import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getLlmModel(llmModelId: number) {
	const { data, error } = await supabaseClient
		.from("llm_models")
		.select()
		.eq("id", llmModelId)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "LLM Model not found with " + "llmModelId " + llmModelId;

		throw new Error(message);
	}

	return data;
}
