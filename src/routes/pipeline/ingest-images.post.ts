import { createError } from "h3";
import { authenticateRequest, requireScope } from "~/utils/authenticate-request";
import { ingestImagesForContext, normalizeIngestImagesBody } from "~/utils/ingest-images";
import { createRequestDbContext } from "~/utils/request-db-context";

export default defineEventHandler(async (event) => {
	try {
		const principal = await authenticateRequest(event);
		requireScope(principal, "images:write");
		const context = createRequestDbContext(principal);
		const body = normalizeIngestImagesBody(await readBody(event));

		return await ingestImagesForContext(context, body);
	} catch (error: unknown) {
		console.error("Error ingesting images:", error);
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
