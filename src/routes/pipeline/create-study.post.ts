import { createError } from "h3";
import { authenticateRequest, requireScope } from "~/utils/authenticate-request";
import { createStudyForContext, normalizeCreateStudyBody } from "~/utils/caption-image-set";
import { createRequestDbContext } from "~/utils/request-db-context";

export default defineEventHandler(async (event) => {
	try {
		const principal = await authenticateRequest(event);
		requireScope(principal, "captions:write");
		const context = createRequestDbContext(principal);
		const body = normalizeCreateStudyBody(await readBody(event));

		return await createStudyForContext(context, body);
	} catch (error: unknown) {
		console.error("Error creating study:", error);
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
