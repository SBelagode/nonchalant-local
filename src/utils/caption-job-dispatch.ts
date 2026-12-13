import { SendMessageBatchCommand, SQSClient } from "@aws-sdk/client-sqs";
import { localCaptionWorker } from "../local/caption-worker";
import { isLocalJob, reserveLocalCaptionTasks } from "../local/local-jobs";
import { createCaptionJobDb, type CaptionJobDb } from "./caption-job-db";

// Reserves pending work exactly as the SQS dispatcher does, then hands the task IDs to the
// in-process worker instead of a queue. Unsent reservations expire after two minutes.
export async function reserveCaptionTasks(jobId?: string, db: CaptionJobDb = createCaptionJobDb()) {
	const { data, error } = await db.rpc("dispatch_caption_generation_tasks", {
		p_job_id: jobId ?? null,
	});
	if (error) throw error;
	return (data ?? []).map(({ task_id }) => task_id);
}

export async function dispatchCaptionJobs(jobId?: string, db: CaptionJobDb = createCaptionJobDb()) {
	if (process.env.CAPTION_JOBS_DISPATCH === "local") {
		const worker = localCaptionWorker();
		if (!worker?.active) throw new Error("The local caption worker is not running");
		// Only jobs this local API created are ever reserved (see src/local/local-jobs.ts).
		if (jobId === undefined) worker.enqueue(await reserveLocalCaptionTasks(db));
		else if (await isLocalJob(db, jobId)) worker.enqueue(await reserveCaptionTasks(jobId, db));
		return;
	}
	const queueUrl = process.env.CAPTION_JOBS_QUEUE_URL;
	if (!queueUrl) throw new Error("CAPTION_JOBS_QUEUE_URL is required");
	const { data, error } = await db.rpc("dispatch_caption_generation_tasks", {
		p_job_id: jobId ?? null,
	});
	if (error) throw error;
	const sqs = new SQSClient({ maxAttempts: 2 });
	// SQS batches contain at most ten messages. Reservations expire if any send fails.
	const sends: Promise<unknown>[] = [];
	for (let offset = 0; offset < data.length; offset += 10) {
		sends.push(
			sqs
				.send(
					new SendMessageBatchCommand({
						QueueUrl: queueUrl,
						Entries: data.slice(offset, offset + 10).map(({ task_id }) => ({
							Id: task_id,
							MessageBody: JSON.stringify({ taskId: task_id }),
						})),
					}),
					{ abortSignal: AbortSignal.timeout(10_000) },
				)
				.then((result) => {
					if (result.Failed?.length)
						throw new Error(`Failed to dispatch ${result.Failed.length} caption tasks`);
				}),
		);
	}
	const results = await Promise.allSettled(sends);
	sqs.destroy();
	const failure = results.find((result) => result.status === "rejected");
	if (failure?.status === "rejected") throw failure.reason;
}

export async function tryDispatchCaptionJobs(jobId: string, db: CaptionJobDb) {
	try {
		await dispatchCaptionJobs(jobId, db);
	} catch (error) {
		// The committed tasks are durable. The scheduled dispatcher recovers them.
		console.error("Caption queue dispatch deferred to scheduled recovery", { jobId, error });
	}
}
