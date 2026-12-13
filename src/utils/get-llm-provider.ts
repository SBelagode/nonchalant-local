import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getLlmProvider(llmProviderId: number) {
	const { data, error } = await supabaseClient
		.from("llm_providers")
		.select()
		.eq("id", llmProviderId)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "LLM Provider not found with " + "llmProviderId " + llmProviderId;

		throw new Error(message);
	}

	return data;
}
