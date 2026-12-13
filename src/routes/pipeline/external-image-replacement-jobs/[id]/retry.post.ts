import { defineEventHandler, getRouterParam } from "h3";
import {
	externalImageJobContext,
	retryExternalImageReplacementJob,
} from "../../../../utils/external-image-replacement-jobs";

export default defineEventHandler(async (event) => {
	const context = await externalImageJobContext(event);
	return retryExternalImageReplacementJob(context, getRouterParam(event, "id") ?? "");
});
