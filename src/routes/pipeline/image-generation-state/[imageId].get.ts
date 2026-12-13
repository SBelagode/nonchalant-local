// LOCAL DEVELOPMENT ONLY. Lets the Funnybone server action confirm, before saving a changed
// context, that this API snapshots context per job and that no job for the image is active.
// Answers only for the caller's own, unshared images in local storage.
import { createError, defineEventHandler, getRouterParam, setResponseHeader } from "h3";
import { z } from "zod";
import { isLocalMode } from "~/local/config";
import { localImageStorage } from "~/local/storage";
import { authenticateRequest } from "~/utils/authenticate-request";
import { createCaptionJobDb } from "~/utils/caption-job-db";
import { findActiveCaptionJob } from "~/utils/caption-jobs";
import { createRequestDbContext } from "~/utils/request-db-context";

export default defineEventHandler(async (event) => {
	setResponseHeader(event, "Cache-Control", "no-store");
	if (!isLocalMode()) throw createError({ statusCode: 404, message: "Not found" });
	const principal = await authenticateRequest(event);
	if (principal.type !== "user") throw createError({ statusCode: 403, message: "Users only" });
	const imageId = getRouterParam(event, "imageId") ?? "";
	if (!z.string().uuid().safeParse(imageId).success) {
		throw createError({ statusCode: 400, message: "Invalid image ID" });
	}
	const context = createRequestDbContext(principal);
	const { data: image, error } = await context.supabase
		.from("images")
		.select("id,url,profile_id,is_common_use")
		.eq("id", imageId)
		.maybeSingle();
	if (error) throw createError({ statusCode: 502, message: "Image lookup failed" });
	if (
		!image ||
		image.profile_id !== principal.userId ||
		image.is_common_use === true ||
		!localImageStorage().keyFromReference(image.url ?? "")
	) {
		throw createError({ statusCode: 403, message: "Only your own local images are supported" });
	}
	const active = await findActiveCaptionJob(createCaptionJobDb(), principal, [imageId]);
	return { supportsContextSnapshots: true, activeJob: active !== null };
});
