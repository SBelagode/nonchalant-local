import { defineEventHandler, getRouterParam, setResponseHeader } from "h3";
import { authenticateRequest, requireScope } from "../../../utils/authenticate-request";
import { getCaptionJob } from "../../../utils/caption-jobs";

export default defineEventHandler(async (event) => {
	setResponseHeader(event, "Cache-Control", "no-store");
	const principal = await authenticateRequest(event);
	requireScope(principal, "captions:write");
	return getCaptionJob(principal, getRouterParam(event, "id"));
});
