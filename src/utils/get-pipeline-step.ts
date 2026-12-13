import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getPipelineStepByName(name: string) {
	const { data, error } = await supabaseClient
		.from("pipeline_steps")
		.select()
		.eq("name", name)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Pipeline Step not found with name " + name;

		throw new Error(message);
	}

	return data;
}

export async function getPipelineStepById(id: number) {
	const { data, error } = await supabaseClient
		.from("pipeline_steps")
		.select()
		.eq("id", id)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Pipeline Step not found with ID " + id;

		throw new Error(message);
	}

	return data;
}
