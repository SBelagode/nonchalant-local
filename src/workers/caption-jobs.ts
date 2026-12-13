import { z } from "zod";
import { isLocalMode, localConfig } from "../local/config";
import { localRetryDecision, retryAfterMs } from "../local/retry-policy";
import { innermostHttpError, summarizeError } from "../utils/summarize-error";
import type { CaptionJobRow, CaptionTaskRow, PipelineStepSnapshot } from "../types/caption-jobs";
import { createCaptionJobDb, type CaptionJobDb } from "../utils/caption-job-db";
import { tryDispatchCaptionJobs } from "../utils/caption-job-dispatch";
import { prepareGeneratedCaptions } from "../utils/generate-captions";
import { makePipelineStepRequestForContext } from "../utils/make-pipeline-step-request";
import type { RequestDbContext, RequestSupabaseClient } from "../utils/request-db-context";

export function classifyCaptionJobError(error: unknown) {
	// The AI SDK may wrap the provider's error; classify by the one that has the HTTP status.
	const candidate = innermostHttpError(error);
	const status = candidate?.statusCode ?? candidate?.status;
	const permanentDatabaseError = ["23503", "23502", "23514", "22P02"].includes(candidate?.code);
	// A provider that marks its error permanent (for example, model not found) is believed.
	const retryable =
		!permanentDatabaseError &&
		candidate?.isRetryable !== false &&
		(!status || status === 408 || status === 409 || status === 429 || status >= 500);
	// Provider errors can contain rendered prompts or credentials. Keep full errors
	// in server logs, and expose only a bounded, generic failure on the status API.
	const message =
		candidate?.name === "TimeoutError" || candidate?.name === "AbortError"
			? "Generation step timed out"
			: status
				? `Generation step failed (upstream status ${status})`
				: "Generation step failed";
	return { retryable, message };
}

export async function processCaptionTask(taskId: string, db: CaptionJobDb = createCaptionJobDb()) {
	const { data, error } = await db.rpc("claim_caption_generation_task", { p_task_id: taskId });
	if (error) throw error;
	if (!data) return; // Already owned, completed, failed, or waiting for backoff.
	const { task, job } = data as unknown as { task: CaptionTaskRow; job: CaptionJobRow };
	try {
		const steps = task.steps as unknown as PipelineStepSnapshot[];
		const outputs = task.outputs as string[];
		const snapshot = steps[outputs.length];
		if (!snapshot) throw Object.assign(new Error("Missing snapshotted step"), { statusCode: 400 });
		// No caller bearer token is retained. Access was checked at submission;
		// writes use worker credentials while preserving the original audit actor.
		const supabase = db as unknown as RequestSupabaseClient;
		const context: RequestDbContext = job.user_id
			? { type: "user", userId: job.user_id, supabase }
			: {
					type: "machine",
					clientId: job.client_id,
					supabase,
				};
		const request = job.request as {
			topics?: string[];
			contextSnapshots?: Record<string, string | null>;
		};
		// Jobs created before snapshots existed have none; their steps read the image row.
		const snapshots = request.contextSnapshots;
		const additionalContext =
			snapshots && Object.hasOwn(snapshots, task.image_id) ? snapshots[task.image_id] : undefined;
		const { result } = await makePipelineStepRequestForContext(
			context,
			task.humor_flavor_id,
			snapshot.step.id,
			task.image_id,
			task.caption_request_id,
			task.llm_prompt_chain_id,
			outputs,
			request.topics ?? [],
			{
				snapshot,
				additionalContext,
				stepIndex: outputs.length,
				finalStep: outputs.length + 1 === steps.length,
				// Locally a model call gets LOCAL_MODEL_TIMEOUT_SECONDS (90 s by default). The lease
				// lasts 13 minutes, so a timed-out call can never be claimed and run twice.
				abortSignal: AbortSignal.timeout(
					isLocalMode() ? localConfig().modelTimeoutSeconds * 1000 : 10 * 60 * 1000,
				),
			},
		);
		const final = outputs.length + 1 === steps.length;
		if (!result?.trim()) throw new Error("Empty step output");
		const captions = final ? prepareGeneratedCaptions(result, task.caption_count) : null;
		if (final && task.caption_count !== 0 && !captions.some((caption) => caption.trim())) {
			throw new Error("No usable captions returned");
		}
		const { data: committed, error: checkpointError } = await db.rpc(
			"checkpoint_caption_generation_task",
			{
				p_task_id: task.id,
				p_lease_token: task.lease_token,
				p_output: result,
				p_captions: captions,
			},
		);
		if (checkpointError) throw checkpointError;
		if (committed && !final) await tryDispatchCaptionJobs(job.id, db);
	} catch (error) {
		console.error("Caption job step failed", {
			jobId: job.id,
			taskId,
			error: isLocalMode() ? summarizeError(error) : error,
		});
		const failure = classifyCaptionJobError(error);
		let retryable = failure.retryable;
		if (isLocalMode()) {
			// See src/local/retry-policy.ts. task.attempts already counts this attempt.
			const decision = localRetryDecision({
				retryable,
				attempt: task.attempts,
				maxAttempts: localConfig().transientRetryAttempts,
				retryAfter: retryAfterMs(error),
			});
			retryable = decision.retry;
			// Still holding the lease, so no other worker can start this step meanwhile.
			if (decision.retry && decision.waitMs > 0) {
				await new Promise((resolve) => setTimeout(resolve, decision.waitMs));
			}
		}
		const { error: saveError } = await db.rpc("fail_caption_generation_task", {
			p_task_id: task.id,
			p_lease_token: task.lease_token,
			p_error: failure.message,
			p_retryable: retryable,
		});
		if (saveError) throw saveError;
	}
}

const messageSchema = z.object({ taskId: z.string().uuid() });

export async function handler(event: { Records: { messageId: string; body: string }[] }) {
	const batchItemFailures: { itemIdentifier: string }[] = [];
	for (const record of event.Records) {
		try {
			const { taskId } = messageSchema.parse(JSON.parse(record.body));
			await processCaptionTask(taskId);
		} catch (error) {
			console.error("Caption queue message failed", { messageId: record.messageId, error });
			batchItemFailures.push({ itemIdentifier: record.messageId });
		}
	}
	return { batchItemFailures };
}
