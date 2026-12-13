import { createError, defineEventHandler, readBody, setResponseStatus } from "h3";
import { authenticateRequest } from "../../utils/authenticate-request";
import {
	quickStudyRequestSchema,
	requireQuickStudyAdmin,
	submitQuickStudyJob,
} from "../../utils/quick-study-jobs";
import { createRequestDbContext } from "../../utils/request-db-context";

export default defineEventHandler(async (event) => {
	const principal = await authenticateRequest(event);
	if (principal.type !== "user")
		throw createError({ statusCode: 403, message: "Quick Study requires a user session" });
	const context = createRequestDbContext(principal);
	if (context.type !== "user")
		throw createError({ statusCode: 403, message: "Quick Study requires a user session" });
	await requireQuickStudyAdmin(context);
	const parsed = quickStudyRequestSchema.safeParse(await readBody(event));
	if (!parsed.success)
		throw createError({
			statusCode: 400,
			message: "An import requires a valid job ID and 1-2000 unique caption rows with image URLs",
		});
	if (Buffer.byteLength(JSON.stringify(parsed.data), "utf8") > 4_000_000)
		throw createError({
			statusCode: 413,
			message: "Import is too large; split it into smaller lists",
		});
	const result = await submitQuickStudyJob(
		context,
		parsed.data as Parameters<typeof submitQuickStudyJob>[1],
	);
	setResponseStatus(event, 202);
	return result;
});
