import { createClient } from "@supabase/supabase-js";

const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

/**
 * Looks up the humor_flavor_step_type from a slug in Supabase.
 *
 * @param slug
 * @returns the Humor Flavor Step Type result
 */
export async function getHumorFlavorStepTypeFromSlug(slug: string) {
	const { data, error } = await supabase
		.from("humor_flavor_step_types")
		.select()
		.eq("slug", slug)
		.single();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Humor flavor step type not found with " + "slug " + slug;

		throw new Error(message);
	}

	return data;
}

/**
 * Looks up the humor_flavor_step_type from an id in Supabase.
 *
 * @param id
 * @returns the Humor Flavor Step Type result
 */
export async function getHumorFlavorStepTypeById(id: number) {
	const { data, error } = await supabase
		.from("humor_flavor_step_types")
		.select()
		.eq("id", id)
		.single();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Humor flavor step type not found with " + "id " + id;

		throw new Error(message);
	}

	return data;
}
