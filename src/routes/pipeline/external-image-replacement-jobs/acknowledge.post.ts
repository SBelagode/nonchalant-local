import { createError, defineEventHandler, readBody } from "h3";
import {
	acknowledgeExternalImageReplacementFailures,
	externalImageJobContext,
} from "../../../utils/external-image-replacement-jobs";

export default defineEventHandler(async (event) => {
	const context = await externalImageJobContext(event);
	const body = await readBody(event);
	if (typeof body?.before !== "string")
		throw createError({ statusCode: 400, message: "An alert timestamp is required" });
	return acknowledgeExternalImageReplacementFailures(context, body.before);
});
