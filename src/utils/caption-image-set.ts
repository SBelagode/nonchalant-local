import { createError } from "h3";
import {
	generateCaptionsForImageForContext,
	normalizeCaptionTopics,
} from "~/utils/generate-captions";
import { getHumorFlavorIdFromSlugForContext } from "~/utils/get-humor-flavor-id-from-slug";
import { getImageForContext } from "~/utils/get-image";
import { getLatestUsableHumorFlavorForContext } from "~/utils/get-latest-usable-humor-flavor";
import { buildActorInsertFields } from "~/utils/request-actor-fields";
import type { RequestDbContext } from "./request-db-context";

export type CaptionImageSetInput = {
	imageIds: string[];
	topics?: unknown;
};

export type CreateImageSetInput = {
	imageIds: string[];
	slug?: string;
	description?: string | null;
};

export type CreateStudyInput = {
	startDatetimeUtc?: string;
	endDatetimeUtc?: string;
	slug?: string;
	description?: string | null;
	isHidden?: boolean;
};

export type GenerateCaptionsForImageSetInput = {
	imageId?: string;
	studyImageSetId?: number;
	studyId?: number;
	humorFlavorSlug?: string;
	topics?: unknown;
	// The context the caller saved and expects this job to use. null means "no context".
	// Omitted means "whatever is saved"; the job snapshots it at submission either way.
	additionalContext?: string | null;
};

export const MAX_ADDITIONAL_CONTEXT_LENGTH = 280;

// Same rules as the app: trimmed, blank means none, at most 280 characters, no template
// placeholders (a "${" could inject another prompt variable).
export function normalizeAdditionalContext(value: unknown): string | null {
	if (value === null) return null;
	if (typeof value !== "string") badRequest("additionalContext must be a string or null");
	const trimmed = value.trim();
	if (!trimmed) return null;
	if (trimmed.length > MAX_ADDITIONAL_CONTEXT_LENGTH) {
		badRequest(`additionalContext must be ${MAX_ADDITIONAL_CONTEXT_LENGTH} characters or fewer`);
	}
	if (trimmed.includes("${")) badRequest('additionalContext cannot include "${"');
	return trimmed;
}

export type CaptionImageSetError = {
	imageId?: string;
	stage: "caption";
	message: string;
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

function toUtcSecondString(date: Date) {
	return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function normalizeOptionalNonEmptyString(value: unknown, fieldName: string) {
	if (value == null) {
		return undefined;
	}

	if (typeof value !== "string" || value.trim() === "") {
		badRequest(`${fieldName} must be a non-empty string`);
	}

	return value.trim();
}

function normalizeRequiredNonEmptyString(value: unknown, fieldName: string) {
	const normalized = normalizeOptionalNonEmptyString(value, fieldName);
	if (normalized == null) {
		badRequest(`${fieldName} must be a non-empty string`);
	}

	return normalized;
}

function normalizeOptionalDescription(value: unknown) {
	if (value == null) {
		return undefined;
	}

	if (typeof value !== "string") {
		badRequest("description must be a string");
	}

	return value.trim() || null;
}

function normalizePositiveInteger(value: unknown, fieldName: string) {
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		badRequest(`${fieldName} must be a positive integer`);
	}

	return value;
}

function normalizeOptionalPositiveInteger(value: unknown, fieldName: string) {
	if (value === undefined) {
		return undefined;
	}

	return normalizePositiveInteger(value, fieldName);
}

function normalizeImageIds(value: unknown) {
	if (!Array.isArray(value) || value.length === 0) {
		badRequest("imageIds must be a non-empty array");
	}

	return value.map((imageId) => {
		if (typeof imageId !== "string" || imageId.trim() === "") {
			badRequest("imageIds must contain strings");
		}

		return imageId.trim();
	});
}

function parseDatetime(value: string, fieldName: string) {
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) {
		badRequest(`${fieldName} must be a valid datetime`);
	}

	return date;
}

function normalizeOptionalDatetime(value: unknown, fieldName: string) {
	if (value === undefined) {
		return undefined;
	}

	const normalized = normalizeRequiredNonEmptyString(value, fieldName);
	return parseDatetime(normalized, fieldName);
}

export function buildDailyStudyWindow(now = new Date()) {
	const startDatetimeUtc = toUtcSecondString(now);
	const endDatetimeUtc = toUtcSecondString(new Date(now.getTime() + 24 * 60 * 60 * 1000));
	const studySlug = startDatetimeUtc.slice(0, 10);
	const imageSetSlug = `${studySlug}-image-set`;

	return {
		studySlug,
		imageSetSlug,
		startDatetimeUtc,
		endDatetimeUtc,
	};
}

export function normalizeCreateImageSetBody(body: unknown): CreateImageSetInput {
	if (body == null || typeof body !== "object" || Array.isArray(body)) {
		badRequest("Request body must be an object");
	}

	const requestBody = body as Partial<CreateImageSetInput>;

	return {
		imageIds: normalizeImageIds(requestBody.imageIds),
		slug: normalizeOptionalNonEmptyString(requestBody.slug, "slug"),
		description: normalizeOptionalDescription(requestBody.description),
	};
}

export function normalizeCreateStudyBody(
	body: unknown,
	now = new Date(),
): Required<CreateStudyInput> {
	if (body != null && (typeof body !== "object" || Array.isArray(body))) {
		badRequest("Request body must be an object");
	}

	const requestBody = (body ?? {}) as Record<string, unknown>;
	const defaultWindow = buildDailyStudyWindow(now);
	const startDate =
		normalizeOptionalDatetime(requestBody.startDatetimeUtc, "startDatetimeUtc") ??
		new Date(defaultWindow.startDatetimeUtc);
	const endDate =
		normalizeOptionalDatetime(requestBody.endDatetimeUtc, "endDatetimeUtc") ??
		new Date(startDate.getTime() + 24 * 60 * 60 * 1000);

	if (endDate.getTime() <= startDate.getTime()) {
		badRequest("endDatetimeUtc must be after startDatetimeUtc");
	}

	const isHidden = requestBody.isHidden;
	if (isHidden != null && typeof isHidden !== "boolean") {
		badRequest("isHidden must be a boolean");
	}

	const startDatetimeUtc = toUtcSecondString(startDate);
	const endDatetimeUtc = toUtcSecondString(endDate);
	const slug =
		normalizeOptionalNonEmptyString(requestBody.slug, "slug") ?? startDatetimeUtc.slice(0, 10);

	return {
		startDatetimeUtc,
		endDatetimeUtc,
		slug,
		description:
			normalizeOptionalDescription(requestBody.description) ?? `Image caption batch for ${slug}`,
		isHidden: typeof isHidden === "boolean" ? isHidden : false,
	};
}

export function normalizeGenerateCaptionsForImageSetBody(
	body: unknown,
): GenerateCaptionsForImageSetInput {
	if (body == null || typeof body !== "object" || Array.isArray(body)) {
		badRequest("Request body must be an object");
	}

	const requestBody = body as Partial<GenerateCaptionsForImageSetInput>;

	const studyImageSetId = normalizeOptionalPositiveInteger(
		requestBody.studyImageSetId,
		"studyImageSetId",
	);
	const studyId = normalizeOptionalPositiveInteger(requestBody.studyId, "studyId");
	const imageId = normalizeOptionalNonEmptyString(requestBody.imageId, "imageId");
	const humorFlavorSlug = normalizeOptionalNonEmptyString(
		requestBody.humorFlavorSlug,
		"humorFlavorSlug",
	);

	if (imageId === undefined && studyImageSetId === undefined) {
		badRequest("imageId or studyImageSetId must be provided");
	}

	if (imageId !== undefined && studyImageSetId !== undefined) {
		badRequest("imageId and studyImageSetId cannot both be provided");
	}
	const hasContext = Object.hasOwn(requestBody, "additionalContext");
	if (hasContext && imageId === undefined) badRequest("additionalContext requires imageId");
	const additionalContext = hasContext
		? normalizeAdditionalContext(requestBody.additionalContext)
		: undefined;

	return {
		...(imageId === undefined ? {} : { imageId }),
		...(studyImageSetId === undefined ? {} : { studyImageSetId }),
		...(studyId === undefined ? {} : { studyId }),
		...(humorFlavorSlug === undefined ? {} : { humorFlavorSlug }),
		topics: normalizeCaptionTopics(requestBody.topics),
		...(additionalContext === undefined ? {} : { additionalContext }),
	};
}

async function insertStudyImageSet(
	context: RequestDbContext,
	input: {
		slug: string;
		sourceCount: number;
		description?: string | null;
	},
) {
	const { data, error } = await context.supabase
		.from("study_image_sets")
		.insert({
			slug: input.slug,
			description:
				input.description ??
				`Image caption batch with ${input.sourceCount} source image${
					input.sourceCount === 1 ? "" : "s"
				}.`,
			...buildActorInsertFields(context),
		})
		.select("id")
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (!data) {
		throw new Error("Failed to create study image set");
	}

	return data.id;
}

async function insertStudyImageSetMappings(
	context: RequestDbContext,
	studyImageSetId: number,
	imageIds: string[],
) {
	const rows = imageIds.map((imageId) => ({
		study_image_set_id: studyImageSetId,
		image_id: imageId,
		...buildActorInsertFields(context),
	}));

	const { error } = await context.supabase.from("study_image_set_image_mappings").insert(rows);

	if (error) {
		throw error;
	}
}

async function insertStudy(
	context: RequestDbContext,
	input: {
		slug: string;
		startDatetimeUtc: string;
		endDatetimeUtc: string;
		description: string | null;
		isHidden: boolean;
	},
) {
	const { data, error } = await context.supabase
		.from("studies")
		.insert({
			slug: input.slug,
			description: input.description,
			is_hidden: input.isHidden,
			start_datetime_utc: input.startDatetimeUtc,
			end_datetime_utc: input.endDatetimeUtc,
			...buildActorInsertFields(context),
		})
		.select("id")
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (!data) {
		throw new Error("Failed to create study");
	}

	return data.id;
}

async function validateImagesExist(context: RequestDbContext, imageIds: string[]) {
	for (const imageId of imageIds) {
		try {
			await getImageForContext(imageId, context);
		} catch (error) {
			throw createError({
				statusCode: 400,
				statusMessage: "Bad Request",
				message: errorMessage(error),
			});
		}
	}
}

export async function createImageSetForContext(
	context: RequestDbContext,
	input: CreateImageSetInput,
) {
	await validateImagesExist(context, input.imageIds);

	const defaultWindow = buildDailyStudyWindow();
	const imageSetSlug = input.slug ?? defaultWindow.imageSetSlug;
	const studyImageSetId = await insertStudyImageSet(context, {
		slug: imageSetSlug,
		sourceCount: input.imageIds.length,
		description: input.description,
	});
	await insertStudyImageSetMappings(context, studyImageSetId, input.imageIds);

	return {
		studyImageSetId,
		imageSetSlug,
		imageIds: input.imageIds,
	};
}

export async function createStudyForContext(
	context: RequestDbContext,
	input: CreateStudyInput = {},
) {
	const normalized = normalizeCreateStudyBody(input);
	const studyId = await insertStudy(context, normalized);

	return {
		studyId,
		studySlug: normalized.slug,
		studyStartDatetimeUtc: normalized.startDatetimeUtc,
		studyEndDatetimeUtc: normalized.endDatetimeUtc,
	};
}

export async function getStudyImageSetImageIdsForContext(
	context: RequestDbContext,
	studyImageSetId: number,
) {
	const { data, error } = await context.supabase
		.from("study_image_set_image_mappings")
		.select("image_id")
		.eq("study_image_set_id", studyImageSetId);

	if (error) {
		throw error;
	}

	const imageIds = (data ?? []).map((row) => row.image_id);
	if (imageIds.length === 0) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "studyImageSetId has no mapped images",
		});
	}

	return imageIds;
}

export async function generateCaptionsForImageSetForContext(
	context: RequestDbContext,
	input: GenerateCaptionsForImageSetInput,
) {
	let imageIds: string[];
	if (input.imageId !== undefined) {
		imageIds = [input.imageId];
	} else if (input.studyImageSetId !== undefined) {
		imageIds = await getStudyImageSetImageIdsForContext(context, input.studyImageSetId);
	} else {
		badRequest("imageId or studyImageSetId must be provided");
	}

	const humorFlavorId =
		input.humorFlavorSlug === undefined
			? undefined
			: await getHumorFlavorIdFromSlugForContext(context, input.humorFlavorSlug);
	const normalizedTopics = normalizeCaptionTopics(input.topics);
	const captions = [];
	const errors: CaptionImageSetError[] = [];

	for (const imageId of imageIds) {
		try {
			const inserted = await generateCaptionsForImageForContext(context, {
				imageId,
				...(input.studyId === undefined ? {} : { studyId: input.studyId }),
				...(humorFlavorId === undefined ? {} : { humorFlavorId }),
				topics: normalizedTopics,
			});
			captions.push(...inserted);
		} catch (error) {
			errors.push({
				imageId,
				stage: "caption",
				message: errorMessage(error),
			});
		}
	}

	return {
		...(input.imageId === undefined ? {} : { imageId: input.imageId }),
		...(input.studyImageSetId === undefined ? {} : { studyImageSetId: input.studyImageSetId }),
		...(input.studyId === undefined ? {} : { studyId: input.studyId }),
		...(humorFlavorId === undefined ? {} : { humorFlavorId }),
		...(input.humorFlavorSlug === undefined ? {} : { humorFlavorSlug: input.humorFlavorSlug }),
		imageIds,
		captionIds: captions.map((caption) => caption.id),
		errors,
	};
}

export async function createCaptionImageSetForContext(
	context: RequestDbContext,
	input: CaptionImageSetInput,
) {
	const studyWindow = buildDailyStudyWindow();
	const imageSetResult = await createImageSetForContext(context, {
		imageIds: input.imageIds,
		slug: studyWindow.imageSetSlug,
	});
	const studyResult = await createStudyForContext(context, {
		slug: studyWindow.studySlug,
		startDatetimeUtc: studyWindow.startDatetimeUtc,
		endDatetimeUtc: studyWindow.endDatetimeUtc,
		description: `Image caption batch for ${studyWindow.studySlug}`,
		isHidden: false,
	});
	const humorFlavorId = await getLatestUsableHumorFlavorForContext(context);
	const captions = [];
	const errors: CaptionImageSetError[] = [];

	for (const imageId of input.imageIds) {
		try {
			const inserted = await generateCaptionsForImageForContext(context, {
				imageId,
				studyId: studyResult.studyId,
				humorFlavorId,
				topics: input.topics,
			});
			captions.push(...inserted);
		} catch (error) {
			errors.push({
				imageId,
				stage: "caption",
				message: errorMessage(error),
			});
		}
	}

	return {
		studyImageSetId: imageSetResult.studyImageSetId,
		imageSetSlug: studyWindow.imageSetSlug,
		studyId: studyResult.studyId,
		studySlug: studyWindow.studySlug,
		studyStartDatetimeUtc: studyWindow.startDatetimeUtc,
		studyEndDatetimeUtc: studyWindow.endDatetimeUtc,
		humorFlavorId,
		imageIds: input.imageIds,
		captionIds: captions.map((caption) => caption.id),
		errors,
	};
}
