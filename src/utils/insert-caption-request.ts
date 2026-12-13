import { createClient } from "@supabase/supabase-js";
import { withInsertAuditFields } from "~/utils/audit-fields";
import { getUserByJwt } from "~/utils/get-user";
import { buildActorInsertFields, getProfileIdForContext } from "./request-actor-fields";
import type { RequestDbContext } from "./request-db-context";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function insertCaptionRequest(jwt: string, imageId: string) {
	try {
		const user = await getUserByJwt(jwt);
		const userId = user.id;

		const newCaptionRequest = withInsertAuditFields(
			{
				profile_id: userId,
				image_id: imageId,
			},
			userId,
		);

		await supabaseClient.auth.setSession({
			access_token: jwt,
			refresh_token: "",
		});

		const { data, error } = await supabaseClient
			.from("caption_requests")
			.insert(newCaptionRequest)
			.select()
			.single();

		if (error) {
			throw error;
		}

		return data;
	} catch (error) {
		console.error("Error inserting Image:", error);
		throw error;
	}
}

export async function insertCaptionRequestForContext(context: RequestDbContext, imageId: string) {
	try {
		const newCaptionRequest = {
			profile_id: getProfileIdForContext(context),
			image_id: imageId,
			...buildActorInsertFields(context),
		};

		const { data, error } = await context.supabase
			.from("caption_requests")
			.insert(newCaptionRequest as never)
			.select()
			.single();

		if (error) {
			throw error;
		}

		return data;
	} catch (error) {
		console.error("Error inserting Image:", error);
		throw error;
	}
}
