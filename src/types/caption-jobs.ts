import type { Database } from "./supabase";

type Row<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];

export type PipelineStepSnapshot = {
	step: Row<"humor_flavor_steps">;
	stepType: Row<"humor_flavor_step_types">;
	model: Row<"llm_models">;
	provider: Row<"llm_providers">;
	inputType: Row<"llm_input_types">;
	outputType: Row<"llm_output_types">;
};

export type CaptionJobRow = Row<"caption_generation_jobs">;
export type CaptionTaskRow = Omit<Row<"caption_generation_tasks">, "status"> & {
	status: "queued" | "running" | "completed" | "failed";
};

export type CaptionJobsDatabase = Database;
