import { createError, defineEventHandler, getRouterParam } from "h3";
import { authenticateRequest } from "../../../../utils/authenticate-request";
import { requireQuickStudyAdmin, retryQuickStudyJob } from "../../../../utils/quick-study-jobs";
import { createRequestDbContext } from "../../../../utils/request-db-context";

export default defineEventHandler(async (event) => {
	const principal = await authenticateRequest(event);
	if (principal.type !== "user")
		throw createError({ statusCode: 403, message: "Quick Study requires a user session" });
	const context = createRequestDbContext(principal);
	if (context.type !== "user")
		throw createError({ statusCode: 403, message: "Quick Study requires a user session" });
	await requireQuickStudyAdmin(context);
	return retryQuickStudyJob(context, getRouterParam(event, "id"));
});
