import { createError } from "h3";
import type { RequestDbContext } from "./request-db-context";

export async function getHumorFlavorIdFromSlugForContext(context: RequestDbContext, slug: string) {
	const { data, error } = await context.supabase
		.from("humor_flavors")
		.select("id")
		.eq("slug", slug)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (!data) {
		throw createError({
			statusCode: 404,
			statusMessage: "Not Found",
			message: `Humor flavor not found with slug ${slug}`,
		});
	}

	return data.id;
}
