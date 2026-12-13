import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "./supabase";

export type QuickStudyInputRow = {
	key: string;
	imageId: string | null;
	imageUrl: string;
	caption: string;
	flavorId: number | null;
	userId: string | null;
	meta: Record<string, unknown> | null;
};
export type QuickStudyTask = {
	id: string;
	job_id: string;
	source_url: string;
	source_image_id: string | null;
	target_image_id: string;
	rows: Json;
	status: "queued" | "running" | "completed" | "failed";
	attempts: number;
	lease_token: string | null;
	lease_expires_at: string | null;
};
export type QuickStudyJob = {
	id: string;
	user_id: string;
	request: Json;
	created_at: string;
	save_mode?: "worker" | "immediate";
	image_host?: string | null;
};
export type QuickStudyJobStatus = {
	jobId: string;
	createdAt: string;
	status: "queued" | "running" | "completed" | "partially_completed" | "failed";
	progress: { total: number; completed: number; failed: number };
	savedImmediately?: boolean;
	replacementsPending?: number;
	rows: Array<
		QuickStudyInputRow & {
			imageId: string | null;
			previewUrl: string;
			pendingUrl: string | null;
			captionId: string | null;
			status: "generating" | "complete" | "error";
			message: string | null;
		}
	>;
};

// Keep the generated schema file untouched. These types describe the accompanying
// migration until the next normal Supabase type generation.
type QuickStudyFunctions = {
	save_quick_study_import: {
		Args: {
			p_job_id: string;
			p_user_id: string;
			p_request: Json;
			p_tasks: Json;
			p_image_host: string;
		};
		Returns: Json;
	};
	finish_external_image_replacement: {
		Args: {
			p_task_id: string;
			p_lease_token: string;
			p_image_url: string | null;
			p_image_host: string;
		};
		Returns: boolean;
	};
	list_external_image_replacement_jobs: {
		Args: {
			p_user_id: string;
			p_status?: string | null;
			p_offset?: number;
			p_limit?: number;
			p_mine?: boolean;
		};
		Returns: Json;
	};
	retry_external_image_replacement_job: {
		Args: { p_task_id: string; p_user_id: string };
		Returns: Json;
	};
	acknowledge_external_image_replacement_failures: {
		Args: { p_user_id: string; p_before: string };
		Returns: number;
	};
	submit_quick_study_import_job: {
		Args: { p_job_id: string; p_user_id: string; p_request: Json; p_tasks: Json };
		Returns: string;
	};
	get_quick_study_import_job: {
		Args: { p_job_id: string; p_user_id: string };
		Returns: Json;
	};
	retry_quick_study_import_job: {
		Args: { p_job_id: string; p_user_id: string };
		Returns: number;
	};
	dispatch_quick_study_import_tasks: {
		Args: { p_job_id?: string | null };
		Returns: { task_id: string }[];
	};
	claim_quick_study_import_task: {
		Args: { p_task_id: string };
		Returns: Json;
	};
	finish_quick_study_import_task: {
		Args: { p_task_id: string; p_lease_token: string; p_image_id: string; p_image_host: string };
		Returns: boolean;
	};
	fail_quick_study_import_task: {
		Args: { p_task_id: string; p_lease_token: string; p_error: string; p_retryable: boolean };
		Returns: undefined;
	};
};
export type QuickStudyJobsDatabase = Omit<Database, "public"> & {
	public: Omit<Database["public"], "Functions"> & {
		Functions: Database["public"]["Functions"] & QuickStudyFunctions;
	};
};
export type QuickStudyJobDb = SupabaseClient<QuickStudyJobsDatabase>;
