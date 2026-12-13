import { createClient } from "@supabase/supabase-js";
import { getAuditUserIdFromJwt, withInsertAuditFields } from "~/utils/audit-fields";
import { buildActorInsertFields } from "./request-actor-fields";
import type { RequestDbContext } from "./request-db-context";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function insertStudyCaptionMappings(
	jwt: string,
	studyId: number,
	captionIds: string[],
) {
	if (captionIds.length === 0) {
		return [];
	}

	const userId = await getAuditUserIdFromJwt(jwt);

	await supabaseClient.auth.setSession({
		access_token: jwt,
		refresh_token: "",
	});

	const rowsToSave = captionIds.map((captionId) =>
		withInsertAuditFields(
			{
				study_id: studyId,
				caption_id: captionId,
			},
			userId,
		),
	);

	const { data, error } = await supabaseClient
		.from("study_caption_mappings")
		.insert(rowsToSave)
		.select();

	if (error) {
		console.error("Error inserting study caption mappings:", error);
		throw error;
	}

	return data;
}

export async function insertStudyCaptionMappingsForContext(
	context: RequestDbContext,
	studyId: number,
	captionIds: string[],
) {
	if (captionIds.length === 0) {
		return [];
	}

	const rowsToSave = captionIds.map((captionId) => ({
		study_id: studyId,
		caption_id: captionId,
		...buildActorInsertFields(context),
	}));

	const { data, error } = await context.supabase
		.from("study_caption_mappings")
		.insert(rowsToSave as never)
		.select();

	if (error) {
		console.error("Error inserting study caption mappings:", error);
		throw error;
	}

	return data;
}
