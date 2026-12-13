import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getLlmPromptType(name: string) {
	const { data, error } = await supabaseClient
		.from("llm_prompt_types")
		.select()
		.eq("name", name)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "LLM Prompt Type not found with name " + name;

		throw new Error(message);
	}

	return data;
}
