import { createClient } from "@supabase/supabase-js";
import { getAuditUserIdFromJwt, withInsertAuditFields } from "~/utils/audit-fields";
import { buildActorInsertFields } from "./request-actor-fields";
import type { RequestDbContext } from "./request-db-context";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function insertLlmPromptChain(jwt: string, captionRequestId: number) {
	try {
		const userId = await getAuditUserIdFromJwt(jwt);

		await supabaseClient.auth.setSession({
			access_token: jwt,
			refresh_token: "",
		});

		const { data, error } = await supabaseClient
			.from("llm_prompt_chains")
			.insert(
				withInsertAuditFields(
					{
						caption_request_id: captionRequestId,
					},
					userId,
				),
			)
			.select("id")
			.single();

		if (error) {
			throw error;
		}

		return data;
	} catch (error: unknown) {
		console.error("Error inserting LLM prompt chain:", error);
		throw error;
	}
}

export async function insertLlmPromptChainForContext(
	context: RequestDbContext,
	captionRequestId: number,
) {
	try {
		const { data, error } = await context.supabase
			.from("llm_prompt_chains")
			.insert({
				caption_request_id: captionRequestId,
				...buildActorInsertFields(context),
			} as never)
			.select("id")
			.single();

		if (error) {
			throw error;
		}

		return data;
	} catch (error: unknown) {
		console.error("Error inserting LLM prompt chain:", error);
		throw error;
	}
}
