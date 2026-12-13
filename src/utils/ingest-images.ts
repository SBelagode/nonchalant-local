import { createError } from "h3";
import type { RequestDbContext } from "./request-db-context";
import { uploadImageFromUrlForContext } from "./upload-image-from-url";

export type IngestImageInput = {
	imageUrl: string;
	sourceUrl?: string;
	sourceType?: string;
	externalId?: string;
	metadata?: Record<string, unknown>;
};

export type IngestImagesInput = {
	images: IngestImageInput[];
	isCommonUse?: boolean;
};

export type IngestImageError = {
	imageUrl?: string;
	stage: "upload";
	message: string;
};

export type UploadedPipelineImage = {
	imageUrl: string;
	imageId: string;
	sourceUrl?: string;
	sourceType?: string;
	externalId?: string;
	metadata?: Record<string, unknown>;
};

function badRequest(message: string): never {
	throw createError({
		statusCode: 400,
		statusMessage: "Bad Request",
		message,
	});
}

function errorMessage(error: unknown) {
	return error instanceof Error ? error.message : String(error);
}

export function normalizeImageUrl(value: unknown) {
	if (typeof value !== "string" || value.trim() === "") {
		badRequest("Missing or invalid imageUrl in POST body");
	}

	const normalized = value.trim();

	try {
		const url = new URL(normalized);
		if (url.protocol !== "http:" && url.protocol !== "https:") {
			badRequest("imageUrl must use http or https");
		}
	} catch {
		badRequest("imageUrl must be a valid URL");
	}

	return normalized;
}

export function normalizeOptionalString(value: unknown, field = "metadata field") {
	if (value == null) {
		return undefined;
	}

	if (typeof value !== "string") {
		badRequest(`${field} must be a string`);
	}

	const normalized = value.trim();
	return normalized === "" ? undefined : normalized;
}

function normalizeOptionalMetadata(value: unknown) {
	if (value == null) {
		return undefined;
	}

	if (typeof value !== "object" || Array.isArray(value)) {
		badRequest("metadata must be an object");
	}

	return value as Record<string, unknown>;
}

export function normalizeIngestImagesBody(body: unknown): IngestImagesInput {
	if (body == null || typeof body !== "object" || Array.isArray(body)) {
		badRequest("Request body must be an object");
	}

	const requestBody = body as Partial<IngestImagesInput>;

	if (!Array.isArray(requestBody.images) || requestBody.images.length === 0) {
		badRequest("images must be a non-empty array");
	}

	return {
		images: requestBody.images.map((image) => {
			if (image == null || typeof image !== "object" || Array.isArray(image)) {
				badRequest("images must contain objects");
			}

			const imageRecord = image as Partial<IngestImageInput>;
			return {
				imageUrl: normalizeImageUrl(imageRecord.imageUrl),
				sourceUrl: normalizeOptionalString(imageRecord.sourceUrl, "sourceUrl"),
				sourceType: normalizeOptionalString(imageRecord.sourceType, "sourceType"),
				externalId: normalizeOptionalString(imageRecord.externalId, "externalId"),
				metadata: normalizeOptionalMetadata(imageRecord.metadata),
			};
		}),
		isCommonUse: requestBody.isCommonUse === true,
	};
}

export async function ingestImagesForContext(context: RequestDbContext, input: IngestImagesInput) {
	const uploadedImages: UploadedPipelineImage[] = [];
	const errors: IngestImageError[] = [];

	for (const image of input.images) {
		try {
			const uploaded = await uploadImageFromUrlForContext(context, {
				imageUrl: image.imageUrl,
				isCommonUse: input.isCommonUse,
			});

			uploadedImages.push({
				imageUrl: image.imageUrl,
				imageId: uploaded.imageId,
				sourceUrl: image.sourceUrl,
				sourceType: image.sourceType,
				externalId: image.externalId,
				metadata: image.metadata,
			});
		} catch (error) {
			errors.push({
				imageUrl: image.imageUrl,
				stage: "upload",
				message: errorMessage(error),
			});
		}
	}

	return {
		uploadedImages,
		errors,
	};
}
