import { createError } from "h3";
import { authenticateRequest } from "~/utils/authenticate-request";
import {
	dedupeCaptionArray,
	normalizeDedupeCaptionArrayBody,
} from "~/utils/dedupe/caption-array-dedupe";
import { requireCaptionDedupeAccess } from "~/utils/dedupe/caption-dedupe";
import { createRequestDbContext } from "~/utils/request-db-context";

export default defineEventHandler(async (event) => {
	try {
		const principal = await authenticateRequest(event);
		const context = createRequestDbContext(principal);
		await requireCaptionDedupeAccess(principal, context);
		const captionIds = normalizeDedupeCaptionArrayBody(await readBody(event));

		return await dedupeCaptionArray(context, captionIds);
	} catch (error: unknown) {
		console.error("Error deduping caption array:", error);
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
