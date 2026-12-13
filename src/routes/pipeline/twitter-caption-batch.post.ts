import { createError } from "h3";
import { authenticateRequest, requireScope } from "~/utils/authenticate-request";
import { createCaptionImageSetForContext } from "~/utils/caption-image-set";
import { normalizeCaptionTopics } from "~/utils/generate-captions";
import {
	ingestImagesForContext,
	normalizeImageUrl,
	normalizeOptionalString,
} from "~/utils/ingest-images";
import { createRequestDbContext } from "~/utils/request-db-context";

type TwitterCaptionBatchImage = {
	imageUrl: string;
	sourceUrl?: string;
	tweetId?: string;
	mediaKey?: string;
	alt?: string;
	postText?: string;
	authorName?: string;
	username?: string;
	collectionName?: string;
};

type TwitterCaptionBatchBody = {
	images: TwitterCaptionBatchImage[];
	isCommonUse?: boolean;
	topics?: unknown;
};

function badRequest(message: string): never {
	throw createError({
		statusCode: 400,
		statusMessage: "Bad Request",
		message,
	});
}

function normalizeBody(body: unknown) {
	if (body == null || typeof body !== "object" || Array.isArray(body)) {
		badRequest("Request body must be an object");
	}

	const requestBody = body as Partial<TwitterCaptionBatchBody>;

	if (!Array.isArray(requestBody.images) || requestBody.images.length === 0) {
		badRequest("images must be a non-empty array");
	}

	return {
		images: requestBody.images.map((image) => {
			if (image == null || typeof image !== "object" || Array.isArray(image)) {
				badRequest("images must contain objects");
			}

			const imageRecord = image as Partial<TwitterCaptionBatchImage>;
			return {
				imageUrl: normalizeImageUrl(imageRecord.imageUrl),
				sourceUrl: normalizeOptionalString(imageRecord.sourceUrl, "sourceUrl"),
				sourceType: "twitter",
				externalId: normalizeOptionalString(imageRecord.tweetId, "tweetId"),
				metadata: {
					tweetId: normalizeOptionalString(imageRecord.tweetId, "tweetId"),
					mediaKey: normalizeOptionalString(imageRecord.mediaKey, "mediaKey"),
					alt: normalizeOptionalString(imageRecord.alt, "alt"),
					postText: normalizeOptionalString(imageRecord.postText, "postText"),
					authorName: normalizeOptionalString(imageRecord.authorName, "authorName"),
					username: normalizeOptionalString(imageRecord.username, "username"),
					collectionName: normalizeOptionalString(imageRecord.collectionName, "collectionName"),
				},
			};
		}),
		isCommonUse: requestBody.isCommonUse === true,
		topics: normalizeCaptionTopics(requestBody.topics),
	};
}

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export default defineEventHandler(async (event) => {
	try {
		const principal = await authenticateRequest(event);
		requireScope(principal, "images:write");
		requireScope(principal, "captions:write");
		const context = createRequestDbContext(principal);
		const body = normalizeBody(await readBody(event));

		const ingestion = await ingestImagesForContext(context, {
			images: body.images,
			isCommonUse: body.isCommonUse,
		});

		if (ingestion.uploadedImages.length === 0) {
			throw createError({
				statusCode: 502,
				statusMessage: "Bad Gateway",
				message: "No images uploaded successfully",
				data: { errors: ingestion.errors },
			});
		}

		const captionResult = await createCaptionImageSetForContext(context, {
			imageIds: ingestion.uploadedImages.map((image) => image.imageId),
			topics: body.topics,
		});
		const imageUrlById = new Map(
			ingestion.uploadedImages.map((image) => [image.imageId, image.imageUrl]),
		);

		return {
			...captionResult,
			uploadedImages: ingestion.uploadedImages.map((image) => ({
				sourceImageUrl: image.imageUrl,
				sourceUrl: image.sourceUrl,
				imageId: image.imageId,
			})),
			errors: [
				...ingestion.errors.map((error) => ({
					imageUrl: error.imageUrl,
					stage: error.stage,
					message: error.message,
				})),
				...captionResult.errors.map((error) => ({
					imageUrl: error.imageId ? imageUrlById.get(error.imageId) : undefined,
					stage: error.stage,
					message: error.message,
				})),
			],
		};
	} catch (error: unknown) {
		console.error("Error running Twitter caption batch:", error);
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
