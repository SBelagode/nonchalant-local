import { createError } from "h3";
import { z } from "zod";
import type { DedupeCaptionArrayResponse, DedupeCaptionInput } from "~/types/dedupe";
import type { RequestDbContext } from "~/utils/request-db-context";
import {
	DEDUPE_EMBEDDING_MODEL,
	MAX_DEDUPE_BUCKET_NAME_BUCKETS,
	MAX_DEDUPE_BUCKET_NAME_CAPTIONS_PER_BUCKET,
	MAX_DEDUPE_CAPTIONS,
	buildDedupeResults,
	createCaptionEmbeddings,
	nameDedupeBuckets,
} from "./caption-dedupe";

// Keep PostgREST filter URLs bounded, including for the maximum 500-caption request.
const CAPTION_FETCH_BATCH_SIZE = 100;
const captionIdSchema = z.string().trim().uuid();

export function normalizeDedupeCaptionArrayBody(body: unknown): string[] {
	if (!Array.isArray(body) || body.length === 0) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "Request body must be a non-empty JSON array of caption IDs",
		});
	}
	if (body.length > MAX_DEDUPE_CAPTIONS) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `Dedupe supports up to ${MAX_DEDUPE_CAPTIONS} captions at a time`,
		});
	}

	const captionIds = body.map((value, index) => {
		const parsed = captionIdSchema.safeParse(value);
		if (!parsed.success) {
			throw createError({
				statusCode: 400,
				statusMessage: "Bad Request",
				message: `Caption ID at index ${index} must be a UUID string`,
			});
		}
		return parsed.data.toLowerCase();
	});

	return [...new Set(captionIds)];
}

export async function getDedupeCaptionsByIds(
	context: RequestDbContext,
	captionIds: string[],
): Promise<DedupeCaptionInput[]> {
	const rowsById = new Map<string, { id: string; content: string | null }>();
	for (let start = 0; start < captionIds.length; start += CAPTION_FETCH_BATCH_SIZE) {
		const { data, error } = await context.supabase
			.from("captions")
			.select("id, content")
			.in("id", captionIds.slice(start, start + CAPTION_FETCH_BATCH_SIZE));
		if (error) {
			throw createError({
				statusCode: 500,
				statusMessage: "Server Error",
				message: "Failed to fetch captions",
				data: error,
			});
		}
		for (const row of data ?? []) rowsById.set(row.id, row);
	}

	const missingCaptionIds = captionIds.filter((id) => !rowsById.has(id));
	if (missingCaptionIds.length > 0) {
		throw createError({
			statusCode: 404,
			statusMessage: "Not Found",
			message: "Some captions were not found or are not accessible",
			data: { missingCaptionIds },
		});
	}

	return captionIds.map((id, index) => ({
		// The shared clustering code uses numeric identities. These are request-local
		// positions, not study mapping IDs, and are never included in this response.
		mappingId: index + 1,
		captionId: id,
		caption: rowsById.get(id)?.content?.trim() ?? "",
		imageId: null,
		imageUrl: null,
		likeCount: null,
	}));
}

export async function dedupeCaptionArray(
	context: RequestDbContext,
	captionIds: string[],
): Promise<DedupeCaptionArrayResponse> {
	const captions = await getDedupeCaptionsByIds(context, captionIds);
	const embeddings = await createCaptionEmbeddings(captions);
	const results = buildDedupeResults({
		captions,
		embeddings,
		embeddingModel: DEDUPE_EMBEDDING_MODEL,
	});
	// Match the method selection used by the study deduplication UI.
	const method = results.hdbscan.buckets.length > 0 ? results.hdbscan : results.cosine;
	const groups = new Map<string, string[]>();
	const usedNames = new Set(["Other"]);

	for (let start = 0; start < method.buckets.length; start += MAX_DEDUPE_BUCKET_NAME_BUCKETS) {
		const buckets = method.buckets.slice(start, start + MAX_DEDUPE_BUCKET_NAME_BUCKETS);
		const { names } = await nameDedupeBuckets(
			buckets.map((bucket) => ({
				id: bucket.id,
				captions: bucket.captions
					.slice(0, MAX_DEDUPE_BUCKET_NAME_CAPTIONS_PER_BUCKET)
					.map(({ caption }) => ({ caption })),
			})),
		);
		const namesById = new Map(names.map(({ id, name }) => [id, name]));
		for (const bucket of buckets) {
			const baseName = namesById.get(bucket.id) ?? bucket.label;
			let name = baseName;
			let suffix = 2;
			while (usedNames.has(name)) name = `${baseName} (${suffix++})`;
			usedNames.add(name);
			groups.set(
				name,
				bucket.captions.map(({ captionId }) => captionId),
			);
		}
	}

	if (method.other.length > 0) {
		groups.set(
			"Other",
			method.other.map(({ captionId }) => captionId),
		);
	}
	return Object.fromEntries(groups);
}
