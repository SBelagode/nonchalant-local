import { createError } from "h3";
import type { RequestDbContext } from "./request-db-context";

type HumorFlavorCandidate = {
	id: number;
};

export async function getLatestUsableHumorFlavorForContext(context: RequestDbContext) {
	const { data, error } = await context.supabase
		.from("humor_flavors")
		.select("id")
		.order("created_datetime_utc", { ascending: false })
		.order("id", { ascending: false })
		.limit(50);

	if (error) {
		throw error;
	}

	const candidates = (data ?? []) as HumorFlavorCandidate[];

	for (const candidate of candidates) {
		const { data: steps, error: stepsError } = await context.supabase
			.from("humor_flavor_steps")
			.select("id")
			.eq("humor_flavor_id", candidate.id)
			.limit(1);

		if (stepsError) {
			throw stepsError;
		}

		if ((steps ?? []).length > 0) {
			return candidate.id;
		}
	}

	throw createError({
		statusCode: 404,
		statusMessage: "Not Found",
		message: "No usable humor flavor found",
	});
}
