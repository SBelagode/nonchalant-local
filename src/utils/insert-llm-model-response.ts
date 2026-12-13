import { createClient } from "@supabase/supabase-js";
import { buildInsertAuditFields } from "~/utils/audit-fields";
import { getUserByJwt } from "~/utils/get-user";
import { buildActorInsertFields, getProfileIdForContext } from "./request-actor-fields";
import type { RequestDbContext } from "./request-db-context";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

type LlmModelResponse = {
	processing_time_seconds: number;
	llm_model_id: number;
	caption_request_id: number;
	llm_prompt_chain_id?: number;
	humor_flavor_step_id?: number;
	llm_system_prompt: string;
	llm_user_prompt: string;
	profile_id: string;
	humor_flavor_id: number;
	created_by_user_id: string | null;
	modified_by_user_id: string | null;
	created_by_client_id?: string;
	modified_by_client_id?: string;
	llm_model_response?: string;
	llm_temperature?: number;
};

export async function insertLlmModelResponse(
	jwt: string,
	processingTimeSeconds: number,
	llmModelId: number,
	captionRequestId: number,
	llmSystemPrompt: string,
	llmUserPrompt: string,
	humorFlavorId: number,
	llmModelResponse?: string | null,
	llmTemperature?: number | null,
	llmPromptChainId?: number | null,
	humorFlavorStepId?: number | null,
) {
	try {
		const user = await getUserByJwt(jwt);
		const userId = user.id;

		const newLlmModelResponse: LlmModelResponse = {
			processing_time_seconds: processingTimeSeconds,
			llm_model_id: llmModelId,
			caption_request_id: captionRequestId,
			llm_system_prompt: llmSystemPrompt,
			llm_user_prompt: llmUserPrompt,
			humor_flavor_id: humorFlavorId,
			profile_id: userId,
			...buildInsertAuditFields(userId),
		};

		if (llmModelResponse && typeof llmModelResponse === "string") {
			newLlmModelResponse.llm_model_response = llmModelResponse;
		}

		if (typeof llmTemperature === "number" && Number.isFinite(llmTemperature)) {
			newLlmModelResponse.llm_temperature = llmTemperature;
		}

		if (typeof llmPromptChainId === "number" && Number.isFinite(llmPromptChainId)) {
			newLlmModelResponse.llm_prompt_chain_id = llmPromptChainId;
		}

		if (typeof humorFlavorStepId === "number" && Number.isFinite(humorFlavorStepId)) {
			newLlmModelResponse.humor_flavor_step_id = humorFlavorStepId;
		}

		await supabaseClient.auth.setSession({
			access_token: jwt,
			refresh_token: "",
		});

		const { data, error } = await supabaseClient
			.from("llm_model_responses")
			.insert(newLlmModelResponse)
			.select("id")
			.single();

		if (error) {
			throw error;
		}

		return data;
	} catch (error: unknown) {
		console.error("Error inserting LLM Model Response:", error);
		throw error;
	}
}

type LlmModelResponseInput = {
	processingTimeSeconds: number;
	llmModelId: number;
	captionRequestId: number;
	llmSystemPrompt: string;
	llmUserPrompt: string;
	humorFlavorId: number;
	llmModelResponse?: string | null;
	llmTemperature?: number | null;
	llmPromptChainId?: number | null;
	humorFlavorStepId?: number | null;
};

function buildLlmModelResponseRow(context: RequestDbContext, input: LlmModelResponseInput) {
	const newLlmModelResponse = {
		processing_time_seconds: input.processingTimeSeconds,
		llm_model_id: input.llmModelId,
		caption_request_id: input.captionRequestId,
		llm_system_prompt: input.llmSystemPrompt,
		llm_user_prompt: input.llmUserPrompt,
		humor_flavor_id: input.humorFlavorId,
		profile_id: getProfileIdForContext(context),
		...buildActorInsertFields(context),
	};

	if (input.llmModelResponse && typeof input.llmModelResponse === "string") {
		Object.assign(newLlmModelResponse, { llm_model_response: input.llmModelResponse });
	}

	if (typeof input.llmTemperature === "number" && Number.isFinite(input.llmTemperature)) {
		Object.assign(newLlmModelResponse, { llm_temperature: input.llmTemperature });
	}

	if (typeof input.llmPromptChainId === "number" && Number.isFinite(input.llmPromptChainId)) {
		Object.assign(newLlmModelResponse, { llm_prompt_chain_id: input.llmPromptChainId });
	}

	if (typeof input.humorFlavorStepId === "number" && Number.isFinite(input.humorFlavorStepId)) {
		Object.assign(newLlmModelResponse, { humor_flavor_step_id: input.humorFlavorStepId });
	}

	return newLlmModelResponse;
}

export async function insertLlmModelResponseForContext(
	context: RequestDbContext,
	processingTimeSeconds: number,
	llmModelId: number,
	captionRequestId: number,
	llmSystemPrompt: string,
	llmUserPrompt: string,
	humorFlavorId: number,
	llmModelResponse?: string | null,
	llmTemperature?: number | null,
	llmPromptChainId?: number | null,
	humorFlavorStepId?: number | null,
) {
	try {
		const newLlmModelResponse = buildLlmModelResponseRow(context, {
			processingTimeSeconds,
			llmModelId,
			captionRequestId,
			llmSystemPrompt,
			llmUserPrompt,
			humorFlavorId,
			llmModelResponse,
			llmTemperature,
			llmPromptChainId,
			humorFlavorStepId,
		});

		const { data, error } = await context.supabase
			.from("llm_model_responses")
			.insert(newLlmModelResponse as never)
			.select("id")
			.single();

		if (error) {
			throw error;
		}

		return data;
	} catch (error: unknown) {
		console.error("Error inserting LLM Model Response:", error);
		throw error;
	}
}
