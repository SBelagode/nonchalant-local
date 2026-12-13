import { createError, defineEventHandler, getRouterParam, setResponseHeader } from "h3";
import { authenticateRequest } from "../../../utils/authenticate-request";
import { getQuickStudyJob, requireQuickStudyAdmin } from "../../../utils/quick-study-jobs";
import { createRequestDbContext } from "../../../utils/request-db-context";

export default defineEventHandler(async (event) => {
	setResponseHeader(event, "Cache-Control", "no-store");
	const principal = await authenticateRequest(event);
	if (principal.type !== "user")
		throw createError({ statusCode: 403, message: "Quick Study requires a user session" });
	const context = createRequestDbContext(principal);
	if (context.type !== "user")
		throw createError({ statusCode: 403, message: "Quick Study requires a user session" });
	await requireQuickStudyAdmin(context);
	return getQuickStudyJob(context, getRouterParam(event, "id"));
});
