import { defineEventHandler } from "h3";
import {
	externalImageJobContext,
	externalImageJobFilters,
	listExternalImageReplacementJobs,
} from "../../../utils/external-image-replacement-jobs";

export default defineEventHandler(async (event) => {
	const context = await externalImageJobContext(event);
	const data = await listExternalImageReplacementJobs(
		context,
		externalImageJobFilters.parse({ mine: "true", status: "failed", limit: 1 }),
	);
	const result = data as { failedAlertCount: number; checkedAt: string };
	return { failedAlertCount: result.failedAlertCount, checkedAt: result.checkedAt };
});
