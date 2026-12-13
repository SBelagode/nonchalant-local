import { createClient } from "@supabase/supabase-js";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getHumorFlavorMix() {
	const { data, error } = await supabaseClient.from("humor_flavor_mix").select();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Humor Flavor Mix is null";

		throw new Error(message);
	}

	return data;
}
