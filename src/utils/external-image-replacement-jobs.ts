import { type H3Event, createError } from "h3";
import { z } from "zod";
import type { QuickStudyJobDb } from "../types/quick-study-jobs";
import { authenticateRequest } from "./authenticate-request";
import { createQuickStudyJobDb } from "./quick-study-job-db";
import { tryDispatchQuickStudyJobs } from "./quick-study-job-dispatch";
import { requireQuickStudyAdmin } from "./quick-study-jobs";
import { type UserRequestDbContext, createRequestDbContext } from "./request-db-context";

export const externalImageJobFilters = z.object({
	status: z.enum(["queued", "running", "completed", "failed"]).optional(),
	offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
	limit: z.coerce.number().int().min(1).max(100).default(25),
	mine: z.enum(["true", "false"]).default("false"),
});
export async function externalImageJobContext(event: H3Event) {
	const principal = await authenticateRequest(event);
	const context = createRequestDbContext(principal);
	if (context.type !== "user")
		throw createError({ statusCode: 403, message: "A user session is required" });
	await requireQuickStudyAdmin(context);
	return context;
}
export async function listExternalImageReplacementJobs(
	context: UserRequestDbContext,
	filters: z.infer<typeof externalImageJobFilters>,
	db: QuickStudyJobDb = createQuickStudyJobDb(),
) {
	const { data, error } = await db.rpc("list_external_image_replacement_jobs", {
		p_user_id: context.userId,
		p_status: filters.status ?? null,
		p_offset: filters.offset,
		p_limit: filters.limit,
		p_mine: filters.mine === "true",
	});
	if (error) throw error;
	return data;
}
export async function retryExternalImageReplacementJob(
	context: UserRequestDbContext,
	taskId: string,
	db: QuickStudyJobDb = createQuickStudyJobDb(),
) {
	if (!z.string().uuid().safeParse(taskId).success)
		throw createError({ statusCode: 400, message: "Invalid image replacement job ID" });
	const { data, error } = await db.rpc("retry_external_image_replacement_job", {
		p_task_id: taskId,
		p_user_id: context.userId,
	});
	if (error) throw error;
	if (!data) throw createError({ statusCode: 404, message: "Image replacement job not found" });
	const result = data as unknown as { jobId: string; importId: string; queued: boolean };
	if (result.queued) await tryDispatchQuickStudyJobs(result.importId, db);
	return result;
}
export async function acknowledgeExternalImageReplacementFailures(
	context: UserRequestDbContext,
	before: string,
	db: QuickStudyJobDb = createQuickStudyJobDb(),
) {
	if (
		!z.string().datetime({ offset: true }).safeParse(before).success ||
		Date.parse(before) > Date.now() + 5000
	)
		throw createError({ statusCode: 400, message: "Invalid alert timestamp" });
	const { data, error } = await db.rpc("acknowledge_external_image_replacement_failures", {
		p_user_id: context.userId,
		p_before: before,
	});
	if (error) throw error;
	return { acknowledged: data };
}
