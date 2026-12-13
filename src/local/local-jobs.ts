// LOCAL DEVELOPMENT ONLY. Keeps the local worker to jobs this local API created.
//
// The restored database contains historical caption jobs imported from production. The
// original dispatcher reserves any pending task in the table, and claiming a task writes to it.
// Locally, only jobs whose request carries contextSnapshots are touched: this copy adds that
// field at submission, and neither the original API nor the imported jobs have it. Each task is
// checked again before it is claimed, including that its image is in local storage, so a
// historical task is never reserved, claimed, retried or sent to a paid model.
import type { CaptionJobDb } from "../utils/caption-job-db";
import { localImageStorage, type LocalImageStorage } from "./storage";

type Log = (message: string, detail?: Record<string, unknown>) => void;

export function isLocalJobRequest(request: unknown) {
	const snapshots = (request as { contextSnapshots?: unknown } | null)?.contextSnapshots;
	return Boolean(snapshots) && typeof snapshots === "object" && !Array.isArray(snapshots);
}

export async function isLocalJob(db: CaptionJobDb, jobId: string) {
	const { data, error } = await db.from("caption_generation_jobs").select("id,request").eq("id", jobId)
		.maybeSingle();
	if (error) throw error;
	return Boolean(data) && isLocalJobRequest(data.request);
}

// Replaces dispatch_caption_generation_tasks(NULL): reserves pending work job by job, and only
// for local jobs, so historical tasks are never marked as dispatched.
export async function reserveLocalCaptionTasks(db: CaptionJobDb, log?: Log) {
	const { data: pending, error } = await db
		.from("caption_generation_tasks")
		.select("job_id")
		.in("status", ["queued", "running"])
		.limit(1000);
	if (error) throw error;
	const jobIds = [...new Set((pending ?? []).map((task) => task.job_id))];
	if (!jobIds.length) return [];
	const { data: jobs, error: jobError } = await db
		.from("caption_generation_jobs")
		.select("id,request")
		.in("id", jobIds);
	if (jobError) throw jobError;
	const local = (jobs ?? []).filter((job) => isLocalJobRequest(job.request));
	const skipped = jobIds.length - local.length;
	if (skipped) log?.("Local worker ignored pending jobs it did not create", { jobs: skipped });
	const taskIds: string[] = [];
	for (const job of local) {
		const { data, error: dispatchError } = await db.rpc("dispatch_caption_generation_tasks", {
			p_job_id: job.id,
		});
		if (dispatchError) throw dispatchError;
		taskIds.push(...(data ?? []).map(({ task_id }) => task_id));
	}
	return taskIds;
}

// Checked before processCaptionTask claims the task, so a refused task is left untouched.
export async function processLocalCaptionTask(
	taskId: string,
	process: (taskId: string) => Promise<void>,
	db: CaptionJobDb,
	{ storage = localImageStorage(), log }: { storage?: Pick<LocalImageStorage, "keyFromReference">; log?: Log } = {},
) {
	const { data: task, error } = await db
		.from("caption_generation_tasks")
		.select("id,job_id,image_id")
		.eq("id", taskId)
		.maybeSingle();
	if (error) throw error;
	if (!task) return;
	if (!(await isLocalJob(db, task.job_id))) {
		log?.("Local worker skipped a job it did not create", { taskId });
		return;
	}
	const { data: image, error: imageError } = await db
		.from("images")
		.select("url")
		.eq("id", task.image_id)
		.maybeSingle();
	if (imageError) throw imageError;
	if (!image || !storage.keyFromReference(image.url ?? "")) {
		log?.("Local worker skipped a task whose image is not in local storage", { taskId });
		return;
	}
	await process(taskId);
}
