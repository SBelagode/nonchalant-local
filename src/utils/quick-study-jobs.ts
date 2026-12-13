import { createError } from "h3";
import { z } from "zod";
import type {
	QuickStudyInputRow,
	QuickStudyJobDb,
	QuickStudyJobStatus,
} from "../types/quick-study-jobs";
import type { Json } from "../types/supabase";
import { createQuickStudyJobDb } from "./quick-study-job-db";
import { tryDispatchQuickStudyJobs } from "./quick-study-job-dispatch";
import type { UserRequestDbContext } from "./request-db-context";

function currentImageHost() {
	const domain = process.env.BASE_DOMAIN;
	if (domain !== "almostcrackd.ai" && domain !== "crackd.ai")
		throw new Error("Invalid image environment");
	return `images.${domain}`;
}

const imageUrl = z
	.string()
	.trim()
	.url()
	.refine((value) => ["http:", "https:"].includes(new URL(value).protocol));
export const quickStudyRequestSchema = z
	.object({
		jobId: z.string().uuid(),
		rows: z
			.array(
				z.object({
					key: z.string().min(1).max(200),
					imageId: z.string().uuid().nullable(),
					imageUrl,
					caption: z.string().trim().min(1).max(100_000),
					flavorId: z.number().int().safe().nullable(),
					userId: z
						.string()
						.nullable()
						.transform((value) =>
							value && z.string().uuid().safeParse(value).success ? value : null,
						),
					meta: z.record(z.unknown()).nullable(),
				}),
			)
			.min(1)
			.max(2000),
	})
	.refine(
		(input) => new Set(input.rows.map((row) => row.key)).size === input.rows.length,
		"Caption keys must be unique",
	);

export async function requireQuickStudyAdmin(context: UserRequestDbContext) {
	const { data, error } = await context.supabase
		.from("profiles")
		.select("is_superadmin")
		.eq("id", context.userId)
		.single();
	if (error || !data?.is_superadmin)
		throw createError({ statusCode: 403, message: "Superadmin access is required" });
}

export async function getQuickStudyJob(
	context: UserRequestDbContext,
	jobId: string,
	db: QuickStudyJobDb = createQuickStudyJobDb(),
) {
	if (!z.string().uuid().safeParse(jobId).success)
		throw createError({ statusCode: 400, message: "Invalid import job ID" });
	const { data, error } = await db.rpc("get_quick_study_import_job", {
		p_job_id: jobId,
		p_user_id: context.userId,
	});
	if (error) throw error;
	if (!data) throw createError({ statusCode: 404, message: "Import job not found" });
	return data as unknown as QuickStudyJobStatus;
}

export async function submitQuickStudyJob(
	context: UserRequestDbContext,
	input: { jobId: string; rows: QuickStudyInputRow[] },
	db: QuickStudyJobDb = createQuickStudyJobDb(),
) {
	const request = { rows: input.rows } as unknown as Json;
	// Recover committed jobs before resolving inputs again. This also handles a
	// lost HTTP response without creating another job, image, or caption.
	const { data: existing, error: lookupError } = await db.rpc("get_quick_study_import_job", {
		p_job_id: input.jobId,
		p_user_id: context.userId,
	});
	if (lookupError) throw lookupError;
	if (existing) {
		// The atomic submit function verifies that the immutable request matches.
		// Reconstructing task plans is unnecessary for a committed job.
		const { data, error } = await db.rpc("save_quick_study_import", {
			p_job_id: input.jobId,
			p_user_id: context.userId,
			p_request: request,
			p_tasks: [],
			p_image_host: currentImageHost(),
		});
		if (error) {
			if (error.message === "Import ID already used with different inputs")
				throw createError({ statusCode: 409, message: error.message });
			throw error;
		}
		await tryDispatchQuickStudyJobs(input.jobId, db);
		return data as unknown as QuickStudyJobStatus;
	}
	const imageIds = [...new Set(input.rows.flatMap((row) => (row.imageId ? [row.imageId] : [])))];
	const images = new Map<string, { id: string; url: string | null }>();
	// PostgREST URLs remain small even for large imports.
	for (let offset = 0; offset < imageIds.length; offset += 100) {
		const ids = imageIds.slice(offset, offset + 100);
		const { data, error } = await context.supabase.from("images").select("id,url").in("id", ids);
		if (error) throw error;
		if (!data || data.length !== ids.length)
			throw createError({ statusCode: 404, message: "An image is missing or inaccessible" });
		for (const image of data) images.set(image.id, image);
	}
	const tasks = new Map<
		string,
		{
			sourceUrl: string;
			sourceImageId: string | null;
			rows: Array<QuickStudyInputRow & { ordinal: number }>;
		}
	>();
	for (const [ordinal, row] of input.rows.entries()) {
		const sourceUrl = (row.imageId ? images.get(row.imageId)?.url : row.imageUrl)?.trim();
		if (!sourceUrl || !imageUrl.safeParse(sourceUrl).success)
			throw createError({ statusCode: 400, message: "An image has no valid source URL" });
		let task = tasks.get(sourceUrl);
		if (!task) {
			task = { sourceUrl, sourceImageId: row.imageId, rows: [] };
			tasks.set(sourceUrl, task);
		} else if (row.imageId) task.sourceImageId ??= row.imageId;
		task.rows.push({ ...row, ordinal });
	}
	const { data, error } = await db.rpc("save_quick_study_import", {
		p_job_id: input.jobId,
		p_user_id: context.userId,
		p_request: request,
		p_tasks: [...tasks.values()] as unknown as Json,
		p_image_host: currentImageHost(),
	});
	if (error) {
		if (error.message === "Import ID already used with different inputs")
			throw createError({ statusCode: 409, message: error.message });
		throw error;
	}
	await tryDispatchQuickStudyJobs(input.jobId, db);
	return data as unknown as QuickStudyJobStatus;
}

export async function retryQuickStudyJob(
	context: UserRequestDbContext,
	jobId: string,
	db: QuickStudyJobDb = createQuickStudyJobDb(),
) {
	await getQuickStudyJob(context, jobId, db);
	const { error } = await db.rpc("retry_quick_study_import_job", {
		p_job_id: jobId,
		p_user_id: context.userId,
	});
	if (error) throw error;
	await tryDispatchQuickStudyJobs(jobId, db);
	return { jobId };
}
