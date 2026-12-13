import { createClient } from "@supabase/supabase-js";
import type { RequestDbContext, RequestSupabaseClient } from "./request-db-context";

function createSupabaseClient(jwt?: string): RequestSupabaseClient {
	return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
		global: jwt
			? {
					headers: {
						Authorization: `Bearer ${jwt}`,
					},
				}
			: undefined,
	});
}

async function getImageWithSupabase(imageId: string, supabase: RequestSupabaseClient) {
	const { data, error } = await supabase.from("images").select().eq("id", imageId).maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "Image not found with " + "imageId " + imageId;

		throw new Error(message);
	}

	return data;
}

export async function getImageForContext(imageId: string, context: RequestDbContext) {
	return getImageWithSupabase(imageId, context.supabase);
}

export async function getImage(imageId: string, jwt?: string) {
	return getImageWithSupabase(imageId, createSupabaseClient(jwt));
}
