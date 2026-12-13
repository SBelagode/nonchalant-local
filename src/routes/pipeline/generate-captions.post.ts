import { createError, getRequestHeader, setResponseHeader, setResponseStatus } from "h3";
import { authenticateRequest, requireScope } from "~/utils/authenticate-request";
import { normalizeGenerateCaptionsForImageSetBody } from "~/utils/caption-image-set";
import { submitCaptionJob } from "~/utils/caption-jobs";
import { createRequestDbContext } from "~/utils/request-db-context";

export default defineEventHandler(async (event) => {
	try {
		const principal = await authenticateRequest(event);
		requireScope(principal, "captions:write");
		const context = createRequestDbContext(principal);
		const body = normalizeGenerateCaptionsForImageSetBody(await readBody(event));

		const job = await submitCaptionJob(context, body, getRequestHeader(event, "idempotency-key"));
		setResponseStatus(event, 202);
		setResponseHeader(event, "Location", job.statusUrl);
		setResponseHeader(event, "Cache-Control", "no-store");
		return job;
	} catch (error: unknown) {
		console.error("Error generating captions:", error);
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
