import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getHumorFlavor(humorFlavorId: number) {
	const { data, error } = await supabaseClient
		.from("humor_flavors")
		.select()
		.eq("id", humorFlavorId)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Humor flavor not found with " + "humorFlavorId " + humorFlavorId;

		throw new Error(message);
	}

	return data;
}
