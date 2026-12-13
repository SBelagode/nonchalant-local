import { createClient } from "@supabase/supabase-js";
import { getLlmPromptType } from "~/utils/get-llm-prompt-type";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

export async function getLlmPrompt(
	humorFlavorId: number,
	pipelineStepId: number,
	llmPromptTypeName: string,
) {
	const llmPromptType = await getLlmPromptType(llmPromptTypeName);
	const llmPromptTypeId: number = llmPromptType.id;

	const { data, error } = await supabaseClient
		.from("llm_prompts")
		.select()
		.eq("humor_flavor_id", humorFlavorId)
		.eq("pipeline_step_id", pipelineStepId)
		.eq("llm_prompt_type_id", llmPromptTypeId)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string =
			"LLM Prompt not found with " +
			"humorFlavorId " +
			humorFlavorId +
			", " +
			"pipelineStepId " +
			pipelineStepId +
			", " +
			"and llmPromptTypeId " +
			llmPromptTypeId;

		throw new Error(message);
	}

	return data;
}

export async function getLlmPromptById(llmPromptId: number) {
	const { data, error } = await supabaseClient
		.from("llm_prompts")
		.select()
		.eq("id", llmPromptId)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		const message: string = "LLM Prompt not found with " + "llmPromptId " + llmPromptId;

		throw new Error(message);
	}

	return data;
}
