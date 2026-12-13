import { createError } from "h3";
import { authenticateRequest } from "~/utils/authenticate-request";
import {
	nameDedupeBuckets,
	normalizeNameDedupeBucketsBody,
	requireCaptionDedupeAccess,
} from "~/utils/dedupe/caption-dedupe";
import { createRequestDbContext } from "~/utils/request-db-context";

export default defineEventHandler(async (event) => {
	try {
		const principal = await authenticateRequest(event);
		const context = createRequestDbContext(principal);
		await requireCaptionDedupeAccess(principal, context);
		const buckets = normalizeNameDedupeBucketsBody(await readBody(event));

		return await nameDedupeBuckets(buckets);
	} catch (error: unknown) {
		console.error("Error naming dedupe buckets:", error);
		const e = error as Partial<{
			statusCode: number;
			statusMessage: string;
			message: string;
			data: unknown;
		}> &
			Error;
		throw createError({
			statusCode: e?.statusCode || 500,
			statusMessage: e?.statusMessage || "Server Error",
			message: e?.message || "Unexpected error",
			data: e?.data,
		});
	}
});
