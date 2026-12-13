import { z } from "zod";
import type { QuickStudyJob, QuickStudyJobDb, QuickStudyTask } from "../types/quick-study-jobs";
import { insertImageForContext } from "../utils/insert-image";
import { createQuickStudyJobDb } from "../utils/quick-study-job-db";
import type { RequestSupabaseClient, UserRequestDbContext } from "../utils/request-db-context";
import {
	storeImageFromUrlForContext,
	uploadImageFromUrlForContext,
} from "../utils/upload-image-from-url";

export function quickStudyImageHost() {
	const root = process.env.BASE_DOMAIN;
	if (!root || !["almostcrackd.ai", "crackd.ai"].includes(root))
		throw new Error("Invalid Quick Study image environment");
	return `images.${root}`;
}
export function isQuickStudyHostedUrl(value: string | null | undefined, host: string) {
	if (typeof value !== "string") return false;
	try {
		const url = new URL(value);
		return (
			url.protocol === "https:" &&
			url.hostname === host &&
			!url.port &&
			!url.username &&
			!url.password
		);
	} catch {
		return false;
	}
}
export function classifyQuickStudyError(error: unknown) {
	const value = error as {
		statusCode?: number;
		status?: number;
		code?: string;
		name?: string;
	} | null;
	const status = value?.statusCode ?? value?.status;
	const permanent = ["23503", "23502", "23514", "22P02"].includes(value?.code ?? "");
	return {
		retryable: !permanent && (!status || [408, 409, 429].includes(status) || status >= 500),
		message: ["TimeoutError", "AbortError"].includes(value?.name ?? "")
			? "Image preparation timed out"
			: status
				? `Image preparation failed (HTTP ${status})`
				: "Image preparation failed",
	};
}

async function loadImage(db: QuickStudyJobDb, id: string) {
	const { data, error } = await db
		.from("images")
		.select("id,url,profile_id")
		.eq("id", id)
		.maybeSingle();
	if (error) throw error;
	return data;
}

export async function processQuickStudyTask(
	taskId: string,
	db: QuickStudyJobDb = createQuickStudyJobDb(),
) {
	const { data, error } = await db.rpc("claim_quick_study_import_task", { p_task_id: taskId });
	if (error) throw error;
	if (!data) return;
	const { task, job } = data as unknown as { task: QuickStudyTask; job: QuickStudyJob };
	if (!task.lease_token) throw new Error("Claim returned no lease token");
	const leaseToken = task.lease_token;
	try {
		const host = quickStudyImageHost();
		const context: UserRequestDbContext = {
			type: "user",
			userId: job.user_id,
			supabase: db as unknown as RequestSupabaseClient,
		};
		if (job.save_mode === "immediate") {
			if (job.image_host !== host)
				throw Object.assign(new Error("Replacement environment mismatch"), { statusCode: 400 });
			const image = await loadImage(db, task.target_image_id);
			let replacementUrl: string | null = null;
			if (image && image.url?.trim() === task.source_url) {
				if (isQuickStudyHostedUrl(image.url, host))
					replacementUrl = new URL(task.source_url).toString();
				else {
					const stored = await storeImageFromUrlForContext(
						context,
						{ imageUrl: task.source_url },
						{
							imageId: task.target_image_id,
							abortSignal: AbortSignal.timeout(2 * 60 * 1000),
						},
					);
					replacementUrl = `https://${host}/${stored.key}`;
				}
			}
			const { error: replacementError } = await db.rpc("finish_external_image_replacement", {
				p_task_id: task.id,
				p_lease_token: leaseToken,
				p_image_url: replacementUrl,
				p_image_host: host,
			});
			if (replacementError) throw replacementError;
			return;
		}
		// An earlier attempt may have saved the image before losing its DB response.
		// IDs and S3 keys are stable across deliveries and explicit retries.
		let image = await loadImage(db, task.target_image_id);
		if (image && image.profile_id !== job.user_id)
			throw Object.assign(new Error("Image actor mismatch"), { statusCode: 400 });
		if (!image && task.source_image_id) {
			const source = await loadImage(db, task.source_image_id);
			if (source && isQuickStudyHostedUrl(source.url, host)) image = source;
		}
		if (!image) {
			if (isQuickStudyHostedUrl(task.source_url, host)) {
				const url = new URL(task.source_url);
				await insertImageForContext(
					context,
					task.target_image_id,
					url.pathname.slice(1) + url.search + url.hash,
					false,
				);
			} else {
				await uploadImageFromUrlForContext(
					context,
					{ imageUrl: task.source_url, isCommonUse: false },
					{
						imageId: task.target_image_id,
						abortSignal: AbortSignal.timeout(2 * 60 * 1000),
					},
				);
			}
			image = await loadImage(db, task.target_image_id);
		}
		if (!image || !isQuickStudyHostedUrl(image.url, host))
			throw Object.assign(new Error("Invalid hosted image result"), { statusCode: 400 });
		const { error: saveError } = await db.rpc("finish_quick_study_import_task", {
			p_task_id: task.id,
			p_lease_token: leaseToken,
			p_image_id: image.id,
			p_image_host: host,
		});
		if (saveError) throw saveError;
	} catch (error) {
		// Keep URLs (which may contain signatures) and input captions out of logs.
		const failure = classifyQuickStudyError(error);
		console.error("Quick Study task failed", { jobId: job.id, taskId, ...failure });
		const { error: saveError } = await db.rpc("fail_quick_study_import_task", {
			p_task_id: task.id,
			p_lease_token: leaseToken,
			p_error: failure.message,
			p_retryable: failure.retryable,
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
			await processQuickStudyTask(taskId);
		} catch {
			console.error("Quick Study queue message failed", { messageId: record.messageId });
			batchItemFailures.push({ itemIdentifier: record.messageId });
		}
	}
	return { batchItemFailures };
}
