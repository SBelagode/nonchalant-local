import { SQSClient, SendMessageBatchCommand } from "@aws-sdk/client-sqs";
import type { QuickStudyJobDb } from "../types/quick-study-jobs";
import { createQuickStudyJobDb } from "./quick-study-job-db";

export async function dispatchQuickStudyJobs(
	jobId?: string,
	db: QuickStudyJobDb = createQuickStudyJobDb(),
) {
	const queueUrl = process.env.QUICK_STUDY_JOBS_QUEUE_URL;
	if (!queueUrl) throw new Error("QUICK_STUDY_JOBS_QUEUE_URL is required");
	const { data, error } = await db.rpc("dispatch_quick_study_import_tasks", {
		p_job_id: jobId ?? null,
	});
	if (error) throw error;
	const sqs = new SQSClient({ maxAttempts: 2 });
	try {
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
						if (result.Failed?.length) throw new Error("Quick Study queue dispatch failed");
					}),
			);
		}
		const results = await Promise.allSettled(sends);
		const failure = results.find((result) => result.status === "rejected");
		if (failure?.status === "rejected") throw failure.reason;
	} finally {
		sqs.destroy();
	}
}

export async function tryDispatchQuickStudyJobs(jobId: string, db: QuickStudyJobDb) {
	try {
		await dispatchQuickStudyJobs(jobId, db);
	} catch (error) {
		// Tasks are already committed. The scheduled dispatcher recovers failed sends.
		console.error("Quick Study dispatch deferred to scheduled recovery", { jobId, error });
	}
}
