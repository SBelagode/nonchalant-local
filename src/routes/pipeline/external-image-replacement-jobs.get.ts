import { createError, defineEventHandler, getQuery } from "h3";
import {
	externalImageJobContext,
	externalImageJobFilters,
	listExternalImageReplacementJobs,
} from "../../utils/external-image-replacement-jobs";

export default defineEventHandler(async (event) => {
	const context = await externalImageJobContext(event);
	const filters = externalImageJobFilters.safeParse(getQuery(event));
	if (!filters.success) throw createError({ statusCode: 400, message: "Invalid job filters" });
	return listExternalImageReplacementJobs(context, filters.data);
});
