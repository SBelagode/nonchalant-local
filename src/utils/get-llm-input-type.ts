import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getLlmInputType(id: number) {
	const { data, error } = await supabaseClient
		.from("llm_input_types")
		.select()
		.eq("id", id)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "LLM Input Type not found with ID " + id;

		throw new Error(message);
	}

	return data;
}
