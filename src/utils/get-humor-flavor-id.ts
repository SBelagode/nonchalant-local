import { createClient } from "@supabase/supabase-js";

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

/**
 * Looks up the humor_flavor_id from a slug in Supabase.
 *
 * @param slug - Slug string (e.g., "roasts-brainrot-zoo-fun-pop")
 * @returns the UUID string of the humor flavor or null
 */
export async function getHumorFlavorIdFromSlug(slug: string): Promise<number | null> {
	const { data, error } = await supabase
		.from("humor_flavors")
		.select("id")
		.eq("slug", slug)
		.single();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Humor flavor not found with " + "slug " + slug;

		throw new Error(message);
	}

	return data.id;
}
