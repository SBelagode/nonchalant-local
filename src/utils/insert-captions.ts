import { createClient } from "@supabase/supabase-js";
import { withInsertAuditFields } from "~/utils/audit-fields";
import { getUserByJwt } from "~/utils/get-user";
import { buildActorInsertFields, getProfileIdForContext } from "./request-actor-fields";
import type { RequestDbContext } from "./request-db-context";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function insertCaptions(
	jwt: string,
	captions: string[],
	imageId: string,
	humorFlavorId: number,
	captionRequestId: number,
	llmPromptChainId: number,
	isPublic = false,
) {
	const user = await getUserByJwt(jwt);
	const userId = user.id;

	const rowsToSave = captions.map((content) =>
		withInsertAuditFields(
			{
				image_id: imageId,
				content,
				is_public: isPublic,
				profile_id: userId,
				humor_flavor_id: humorFlavorId,
				caption_request_id: captionRequestId,
				llm_prompt_chain_id: llmPromptChainId,
			},
			userId,
		),
	);

	await supabaseClient.auth.setSession({
		access_token: jwt,
		refresh_token: "",
	});

	const { data, error } = await supabaseClient.from("captions").insert(rowsToSave).select();

	if (error) {
		console.error("Error inserting Caption:", error);

		throw "Error inserting captions: " + error;
	}

	return data;
}

export async function insertCaptionsForContext(
	context: RequestDbContext,
	captions: string[],
	imageId: string,
	humorFlavorId: number,
	captionRequestId: number,
	llmPromptChainId: number,
	isPublic = false,
) {
	const rowsToSave = captions.map((content) => ({
		image_id: imageId,
		content,
		is_public: isPublic,
		profile_id: getProfileIdForContext(context),
		humor_flavor_id: humorFlavorId,
		caption_request_id: captionRequestId,
		llm_prompt_chain_id: llmPromptChainId,
		...buildActorInsertFields(context),
	}));

	const { data, error } = await context.supabase
		.from("captions")
		.insert(rowsToSave as never)
		.select();

	if (error) {
		console.error("Error inserting Caption:", error);

		throw "Error inserting captions: " + error;
	}

	return data;
}
