import type { PipelineStepSnapshot } from "../types/caption-jobs";
import { resolveModelOverride } from "../local/model-overrides";
import type { RequestDbContext } from "./request-db-context";

export async function snapshotFlavorSteps(
	context: RequestDbContext,
	flavorId: number,
): Promise<PipelineStepSnapshot[]> {
	const { data: steps, error } = await context.supabase
		.from("humor_flavor_steps")
		.select()
		.eq("humor_flavor_id", flavorId)
		.order("order_by")
		.order("id");
	if (error) throw error;
	if (!steps?.length) throw new Error(`Humor flavor ${flavorId} has no steps`);
	return Promise.all(
		steps.map(async (step) => {
			const [model, stepType, inputType, outputType] = await Promise.all([
				context.supabase.from("llm_models").select().eq("id", step.llm_model_id).single(),
				context.supabase
					.from("humor_flavor_step_types")
					.select()
					.eq("id", step.humor_flavor_step_type_id)
					.single(),
				context.supabase.from("llm_input_types").select().eq("id", step.llm_input_type_id).single(),
				context.supabase
					.from("llm_output_types")
					.select()
					.eq("id", step.llm_output_type_id)
					.single(),
			]);
			for (const result of [model, stepType, inputType, outputType]) {
				if (result.error) throw result.error;
			}
			// A local model override is applied here too, so the job's snapshot names the model that
			// will actually run (src/local/model-overrides.ts).
			const { model: runModel } = await resolveModelOverride(model.data as never, context.supabase);
			model.data = runModel as typeof model.data;
			const provider = await context.supabase
				.from("llm_providers")
				.select()
				.eq("id", model.data.llm_provider_id)
				.single();
			if (provider.error) throw provider.error;
			if (!step.llm_system_prompt || !step.llm_user_prompt)
				throw new Error(`Step ${step.id} is missing prompts`);
			if (!["OpenAI", "Google", "xAI"].includes(provider.data.name))
				throw new Error(`Unsupported provider for step ${step.id}`);
			if (!["text-only", "image-and-text"].includes(inputType.data.slug))
				throw new Error(`Unsupported input type for step ${step.id}`);
			if (!["string", "array"].includes(outputType.data.slug))
				throw new Error(`Unsupported output type for step ${step.id}`);
			return {
				step,
				model: model.data,
				provider: provider.data,
				stepType: stepType.data,
				inputType: inputType.data,
				outputType: outputType.data,
			};
		}),
	);
}
