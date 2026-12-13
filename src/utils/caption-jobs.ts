import { isDeepStrictEqual } from "node:util";
import { createError } from "h3";
import { z } from "zod";
import type { Json } from "../types/supabase";
import type { AuthPrincipal } from "./authenticate-request";
import { createCaptionJobDb, type CaptionJobDb } from "./caption-job-db";
import { tryDispatchCaptionJobs } from "./caption-job-dispatch";
import { snapshotFlavorSteps } from "./caption-job-snapshot";
import {
	getStudyImageSetImageIdsForContext,
	type GenerateCaptionsForImageSetInput,
} from "./caption-image-set";
import { getHumorFlavorIdFromSlugForContext } from "./get-humor-flavor-id-from-slug";
import { withImageSubmissionLocks } from "./image-submission-lock";
import type { RequestDbContext } from "./request-db-context";
import { isLocalMode, localConfig } from "../local/config";
import { localImageStorage } from "../local/storage";

// Saved context compares as the app stores it: trimmed, blank meaning none.
export const normalizeSavedContext = (value: unknown) =>
	(typeof value === "string" ? value.trim() : "") || null;

export async function findActiveCaptionJob(
	db: CaptionJobDb,
	principal: { type: "user" | "machine"; userId?: string; clientId?: string },
	imageIds: string[],
) {
	const { data: tasks, error } = await db
		.from("caption_generation_tasks")
		.select("job_id")
		.in("image_id", imageIds)
		.in("status", ["queued", "running"]);
	if (error) throw error;
	const jobIds = [...new Set((tasks ?? []).map((task) => task.job_id))];
	if (!jobIds.length) return null;
	let query = db.from("caption_generation_jobs").select("id").in("id", jobIds);
	query =
		principal.type === "user"
			? query.eq("user_id", principal.userId)
			: query.eq("client_id", principal.clientId);
	const { data: jobs, error: jobError } = await query.limit(1);
	if (jobError) throw jobError;
	return jobs?.[0]?.id ?? null;
}

function owner(principal: Pick<AuthPrincipal, "type"> & { userId?: string; clientId?: string }) {
	return {
		p_user_id: principal.type === "user" ? principal.userId : null,
		p_client_id: principal.type === "machine" ? principal.clientId : null,
	};
}

export function captionJobLocation(jobId: string) {
	return `/pipeline/caption-job/${jobId}`;
}

export function normalizeIdempotencyKey(value?: string) {
	if (value === undefined) return null;
	if (!value.trim() || value.length > 200)
		throw createError({
			statusCode: 400,
			message: "Idempotency-Key must contain 1–200 characters",
		});
	return value.trim();
}

async function findIdempotentJob(
	context: RequestDbContext,
	input: GenerateCaptionsForImageSetInput,
	key: string | null,
	db: CaptionJobDb,
) {
	if (!key) return null;
	let query = db.from("caption_generation_jobs").select("id,request").eq("idempotency_key", key);
	query =
		context.type === "user"
			? query.eq("user_id", context.userId)
			: query.eq("client_id", context.clientId);
	const { data, error } = await query.maybeSingle();
	if (error) throw error;
	if (!data) return null;
	// JSONB ignores property order. Inputs are normalized by the route. The snapshot the server
	// added is not part of the caller's input, so it is left out of the comparison: a retry
	// returns the original job, which keeps the context it started with.
	const { contextSnapshots: _snapshot, ...storedInput } = (data.request ?? {}) as Record<
		string,
		unknown
	>;
	if (!isDeepStrictEqual(storedInput, JSON.parse(JSON.stringify(input))))
		throw createError({
			statusCode: 409,
			message: "Idempotency key already used with different inputs",
			data: { code: "idempotency_conflict" },
		});
	await tryDispatchCaptionJobs(data.id, db);
	return { jobId: data.id, statusUrl: captionJobLocation(data.id) };
}

export async function submitCaptionJob(
	context: RequestDbContext,
	input: GenerateCaptionsForImageSetInput,
	idempotencyKey?: string,
	db: CaptionJobDb = createCaptionJobDb(),
) {
	const key = normalizeIdempotencyKey(idempotencyKey);
	const actor = owner(context);
	if (isLocalMode() && !localConfig().allowPaidLlmCalls) {
		throw createError({
			statusCode: 503,
			message: "Caption generation is off: set LOCAL_ALLOW_PAID_LLM_CALLS=true to allow paid AI calls",
			data: { code: "paid_calls_disabled" },
		});
	}

	const existing = await findIdempotentJob(context, input, key, db);
	if (existing) return existing;

	const imageIds = [
		...new Set(
			input.imageId
				? [input.imageId]
				: await getStudyImageSetImageIdsForContext(context, input.studyImageSetId),
		),
	];
	if (imageIds.length > 100 || imageIds.some((id) => !z.string().uuid().safeParse(id).success)) {
		throw createError({ statusCode: 400, message: "A job requires at most 100 valid image UUIDs" });
	}
	// Read with the caller's credentials, so RLS decides which images are accessible.
	const { data: images, error: imageError } = await context.supabase
		.from("images")
		.select("id,url,additional_context")
		.in("id", imageIds);
	if (imageError) throw imageError;
	if (images.length !== imageIds.length)
		throw createError({ statusCode: 404, message: "An image was not found or is inaccessible" });
	if (isLocalMode()) {
		const storage = localImageStorage();
		if (images.some((image) => !storage.keyFromReference(image.url ?? ""))) {
			throw createError({
				statusCode: 403,
				message: "Local mode only captions images uploaded through this local API",
				data: { code: "image_not_local" },
			});
		}
	}

	// Each job keeps its own copy of the context, taken now. Steps read this copy, never the
	// image row, so editing images.additional_context cannot change a job that is running.
	const contextSnapshots = Object.fromEntries(
		images.map((image) => [image.id, normalizeSavedContext(image.additional_context)]),
	);
	if (input.additionalContext !== undefined && input.imageId !== undefined) {
		if (contextSnapshots[input.imageId] !== input.additionalContext) {
			throw createError({
				statusCode: 409,
				message: "The saved context changed. Review it and try again.",
				data: { code: "context_mismatch" },
			});
		}
	}
	const request = JSON.parse(JSON.stringify({ ...input, contextSnapshots })) as Json;

	const ownerKey = context.type === "user" ? `user:${context.userId}` : `client:${context.clientId}`;
	return withImageSubmissionLocks(
		imageIds.map((imageId) => `${ownerKey}:${imageId}`),
		async () => {
			// A simultaneous request with the same key may have just inserted this job.
			const raced = await findIdempotentJob(context, input, key, db);
			if (raced) return raced;
			// One active job per owner and image. Held under the lock until the job is inserted.
			if (await findActiveCaptionJob(db, context, imageIds)) {
				throw createError({
					statusCode: 409,
					message: "Captions are already being generated for this image",
					data: { code: "generation_in_progress" },
				});
			}
			return insertCaptionJob(context, input, key, actor, request, imageIds, db);
		},
	);
}

async function insertCaptionJob(
	context: RequestDbContext,
	input: GenerateCaptionsForImageSetInput,
	key: string | null,
	actor: ReturnType<typeof owner>,
	request: Json,
	imageIds: string[],
	db: CaptionJobDb,
) {
	if (input.studyId !== undefined) {
		const { data: study, error } = await context.supabase
			.from("studies")
			.select("id,created_by_user_id")
			.eq("id", input.studyId)
			.maybeSingle();
		if (error) throw error;
		if (!study) throw createError({ statusCode: 404, message: "Study not found" });
		if (context.type === "user" && study.created_by_user_id !== context.userId) {
			throw createError({
				statusCode: 403,
				message: "Only the study owner can schedule captions for this study",
			});
		}
	}
	let flavors: { humor_flavor_id: number; caption_count: number | null }[];
	if (input.humorFlavorSlug !== undefined) {
		flavors = [
			{
				humor_flavor_id: await getHumorFlavorIdFromSlugForContext(context, input.humorFlavorSlug),
				caption_count: null,
			},
		];
	} else {
		const { data, error } = await context.supabase
			.from("humor_flavor_mix")
			.select("humor_flavor_id,caption_count");
		if (error) throw error;
		flavors = data;
	}
	if (!flavors.length || flavors.length * imageIds.length > 100) {
		throw createError({
			statusCode: 400,
			message: "A job must contain between 1 and 100 image/flavor combinations",
		});
	}
	const plans = await Promise.all(
		flavors.map(async (flavor) => ({
			humorFlavorId: flavor.humor_flavor_id,
			captionCount: flavor.caption_count,
			steps: await snapshotFlavorSteps(context, flavor.humor_flavor_id),
		})),
	);
	const tasks = imageIds.flatMap((imageId) => plans.map((plan) => ({ imageId, ...plan })));
	const { data: jobId, error } = await db.rpc("submit_caption_generation_job", {
		...actor,
		p_idempotency_key: key,
		p_request: request,
		p_tasks: tasks as unknown as Json,
	});
	if (error) {
		if (error.message === "Idempotency key already used with different inputs")
			throw createError({
				statusCode: 409,
				message: error.message,
				data: { code: "idempotency_conflict" },
			});
		// Raised by the database-level guard in proposed-migrations/031, once applied.
		if (error.message === "generation_in_progress")
			throw createError({
				statusCode: 409,
				message: "Captions are already being generated for this image",
				data: { code: "generation_in_progress" },
			});
		throw error;
	}
	await tryDispatchCaptionJobs(jobId, db);
	return { jobId, statusUrl: captionJobLocation(jobId) };
}

export type CaptionTaskProgress = {
	taskId: string;
	imageId: string;
	humorFlavorId: number;
	status: "queued" | "running" | "completed" | "failed";
	completedSteps: number;
	totalSteps: number;
	attempts: number;
	captionIds: string[];
	error: string | null;
	updatedAt: string;
};

export function summarizeCaptionJob(tasks: CaptionTaskProgress[]) {
	const completed = tasks.filter((task) => task.status === "completed").length;
	const failed = tasks.filter((task) => task.status === "failed").length;
	const terminal = completed + failed === tasks.length;
	const status = terminal
		? failed === 0
			? "completed"
			: completed === 0
				? "failed"
				: "partially_completed"
		: tasks.some((task) => task.status !== "queued" || task.completedSteps > 0 || task.attempts > 0)
			? "running"
			: "queued";
	return {
		status,
		progress: {
			total: tasks.length,
			completed,
			failed,
			completedSteps: tasks.reduce((sum, task) => sum + task.completedSteps, 0),
			totalSteps: tasks.reduce((sum, task) => sum + task.totalSteps, 0),
		},
		captionIds: tasks.flatMap((task) => task.captionIds),
		errors: tasks
			.filter((task) => task.status === "failed")
			.map((task) => ({
				imageId: task.imageId,
				humorFlavorId: task.humorFlavorId,
				stage: "caption",
				step: task.completedSteps + 1,
				message: task.error,
			})),
	};
}

export async function getCaptionJob(
	principal: AuthPrincipal,
	jobId: string,
	db: CaptionJobDb = createCaptionJobDb(),
) {
	if (!z.string().uuid().safeParse(jobId).success)
		throw createError({ statusCode: 400, message: "Invalid job ID" });
	const { data, error } = await db.rpc("get_caption_generation_job", {
		p_job_id: jobId,
		...owner(principal),
	});
	if (error) throw error;
	if (!data) throw createError({ statusCode: 404, message: "Caption job not found" });
	const job = data as unknown as {
		jobId: string;
		request: GenerateCaptionsForImageSetInput;
		createdAt: string;
		tasks: CaptionTaskProgress[];
	};
	return {
		...job.request,
		jobId: job.jobId,
		statusUrl: captionJobLocation(job.jobId),
		createdAt: job.createdAt,
		imageIds: [...new Set(job.tasks.map((task) => task.imageId))],
		...summarizeCaptionJob(job.tasks),
		tasks: job.tasks,
	};
}
