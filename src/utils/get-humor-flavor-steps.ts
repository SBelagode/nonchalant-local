import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getHumorFlavorSteps(humorFlavorId: number) {
	const { data, error } = await supabaseClient
		.from("humor_flavor_steps")
		.select()
		.eq("humor_flavor_id", humorFlavorId)
		.order("order_by");

	if (error) {
		throw error;
	}

	if (data === null || data.length === 0) {
		const message: string = "Humor flavor steps not found with humorFlavorId " + humorFlavorId;

		throw new Error(message);
	}

	return data;
}

export async function getHumorFlavorStepById(id: number) {
	const { data, error } = await supabaseClient
		.from("humor_flavor_steps")
		.select()
		.eq("id", id)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Humor flavor step not found with id " + id;

		throw new Error(message);
	}

	return data;
}
