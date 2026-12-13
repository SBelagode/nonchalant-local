import { createOpenAI } from "@ai-sdk/openai";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { APICallError, generateObject } from "ai";
import { z } from "zod";
import { requireServiceRoleAuditUserId, withUpdateAuditFields } from "./audit-fields.ts";

type CaptionAlignmentRow = {
	id: string;
	content: string | null;
	image_id: string;
};

type ImageContextRow = {
	id: string;
	image_description: string | null;
	celebrity_recognition: string | null;
};

type StudyCaptionMappingRow = {
	id: number;
	caption_id: string;
};

type BackfillScope = "studies" | "all";

type BackfillCaptionImageAlignmentOptions = {
	batchSize?: number;
	concurrency?: number;
	requestsPerMinute?: number;
	scope?: BackfillScope;
};

const DEFAULT_MODEL = "gpt-5.4-2026-03-05";
const DEFAULT_BATCH_SIZE = 100;
const DEFAULT_CONCURRENCY = 25;
const DEFAULT_REQUESTS_PER_MINUTE = 1_000;
const DEFAULT_SCOPE: BackfillScope = "studies";
const DEFAULT_MAX_RETRIES = 5;
const MIN_RETRY_DELAY_MS = 1_000;

const IMAGE_ALIGNMENT_PROMPT = `You are an expert meme analyst. Analyze how well a caption matches an image based on its description.
Consider:
- Does the caption's emotional tone match the image's emotional affordance?
- Does the caption exploit the visual reaction shown in the image?
- Is there a mismatch between what the image shows and what the caption says?
- How well does the humor mechanism align with the image's reaction type?

Return ONLY valid JSON:
{"alignment_score": 0.0-1.0, "emotional_match": "high|medium|low",
"reaction_exploitation": "strong|moderate|weak", "mismatch_type": "description or none",
"humor_mechanism": "brief description", "improvement_suggestions": ["suggestion1", "suggestion2"]}

Image: {images.image_description}
Caption: {captions.content}

Analyze alignment (JSON only).`;

const imageAlignmentSchema = z.object({
	alignment_score: z.number().min(0).max(1),
	emotional_match: z.enum(["high", "medium", "low"]),
	reaction_exploitation: z.enum(["strong", "moderate", "weak"]),
	mismatch_type: z.enum(["description", "none"]),
	humor_mechanism: z.string().min(1),
	improvement_suggestions: z.array(z.string()),
});

type ImageAlignmentReasoning = z.infer<typeof imageAlignmentSchema>;

function resolvePositiveInt(value: string | undefined, fallback: number) {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveBatchSize(batchSize: number) {
	return resolvePositiveInt(process.env.CAPTION_IMAGE_ALIGNMENT_BACKFILL_BATCH_SIZE, batchSize);
}

function resolveConcurrency(concurrency: number) {
	return resolvePositiveInt(process.env.CAPTION_IMAGE_ALIGNMENT_BACKFILL_CONCURRENCY, concurrency);
}

function resolveModel() {
	return process.env.CAPTION_IMAGE_ALIGNMENT_MODEL?.trim() || DEFAULT_MODEL;
}

function resolveRequestsPerMinute(requestsPerMinute: number) {
	return resolvePositiveInt(
		process.env.CAPTION_IMAGE_ALIGNMENT_REQUESTS_PER_MINUTE,
		requestsPerMinute,
	);
}

function resolveScope(scope: BackfillScope | undefined) {
	const normalized = (process.env.CAPTION_IMAGE_ALIGNMENT_SCOPE ?? scope ?? DEFAULT_SCOPE)
		.trim()
		.toLowerCase();

	if (normalized !== "studies" && normalized !== "all") {
		throw new Error(
			`Invalid caption image alignment scope "${normalized}". Expected "studies" or "all".`,
		);
	}

	return normalized as BackfillScope;
}

function buildPrompt(imageDescription: string, captionContent: string) {
	return IMAGE_ALIGNMENT_PROMPT.replace("{images.image_description}", imageDescription).replace(
		"{captions.content}",
		captionContent,
	);
}

async function processWithConcurrency<T>(
	items: T[],
	concurrency: number,
	handler: (item: T) => Promise<void>,
) {
	const resolvedConcurrency = Math.max(1, Math.min(concurrency, items.length || 1));
	let index = 0;

	const workers = Array.from({ length: resolvedConcurrency }, async () => {
		while (index < items.length) {
			const currentIndex = index;
			index += 1;
			await handler(items[currentIndex] as T);
		}
	});

	await Promise.all(workers);
}

function createRequestPacer(requestsPerMinute: number) {
	const safeRequestsPerMinute = Math.max(1, requestsPerMinute);
	const intervalMs = Math.ceil(60_000 / safeRequestsPerMinute);
	let nextAvailableAt = 0;
	let queue = Promise.resolve();

	return async function waitForSlot() {
		const waitForTurn = queue.then(async () => {
			const now = Date.now();
			const waitMs = Math.max(0, nextAvailableAt - now);

			if (waitMs > 0) {
				await new Promise((resolve) => setTimeout(resolve, waitMs));
			}

			nextAvailableAt = Math.max(nextAvailableAt, Date.now()) + intervalMs;
		});

		queue = waitForTurn.catch(() => {});
		await waitForTurn;
	};
}

function parseRetryDelayMs(error: unknown) {
	if (!APICallError.isInstance(error)) {
		return null;
	}

	const retryAfterHeader = error.responseHeaders?.["retry-after"];
	if (retryAfterHeader) {
		const retryAfterSeconds = Number.parseFloat(retryAfterHeader);
		if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
			return Math.max(MIN_RETRY_DELAY_MS, Math.ceil(retryAfterSeconds * 1_000));
		}
	}

	const possiblePayloads = [error.data, error.responseBody];

	for (const payload of possiblePayloads) {
		let parsedPayload: unknown = payload;

		if (typeof payload === "string") {
			try {
				parsedPayload = JSON.parse(payload);
			} catch {
				parsedPayload = null;
			}
		}

		const retryDelay = (
			parsedPayload as { error?: { details?: Array<{ retryDelay?: string }> } }
		)?.error?.details?.find((detail) => typeof detail?.retryDelay === "string")?.retryDelay;

		if (!retryDelay) {
			continue;
		}

		const secondsMatch = /^(\d+(?:\.\d+)?)s$/i.exec(retryDelay.trim());
		if (!secondsMatch) {
			continue;
		}

		const retryDelaySeconds = Number.parseFloat(secondsMatch[1] ?? "");
		if (Number.isFinite(retryDelaySeconds) && retryDelaySeconds > 0) {
			return Math.max(MIN_RETRY_DELAY_MS, Math.ceil(retryDelaySeconds * 1_000));
		}
	}

	return null;
}

function isRetryableRateLimitError(error: unknown) {
	return APICallError.isInstance(error) && error.statusCode === 429 && error.isRetryable;
}

async function wait(ms: number) {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchImageDescriptions(supabase: SupabaseClient, imageIds: string[]) {
	if (imageIds.length === 0) {
		return new Map<string, string>();
	}

	const { data, error } = await supabase
		.from("images")
		.select("id, image_description, celebrity_recognition")
		.in("id", imageIds);

	if (error) {
		throw error;
	}

	const descriptions = new Map<string, string>();
	const missingImageDescriptionIds: string[] = [];
	const missingCelebrityRecognitionIds: string[] = [];

	for (const image of (data ?? []) as ImageContextRow[]) {
		if (image.image_description == null) {
			missingImageDescriptionIds.push(image.id);
			continue;
		}

		if (image.celebrity_recognition == null) {
			missingCelebrityRecognitionIds.push(image.id);
			continue;
		}

		const imageDescription = image.image_description?.trim();
		if (!imageDescription) {
			continue;
		}

		descriptions.set(image.id, imageDescription);
	}

	if (missingImageDescriptionIds.length > 0 || missingCelebrityRecognitionIds.length > 0) {
		throw new Error(
			`Cannot backfill caption image alignment when required image fields are NULL. Missing images.image_description for ids: ${missingImageDescriptionIds.join(", ") || "none"}. Missing images.celebrity_recognition for ids: ${missingCelebrityRecognitionIds.join(", ") || "none"}.`,
		);
	}

	return descriptions;
}

async function fetchCaptionBatchForAllScope(
	supabase: SupabaseClient,
	batchSize: number,
	lastCaptionId: string | null,
) {
	let query = supabase
		.from("captions")
		.select("id, content, image_id")
		.or("image_alignment_score.is.null,image_alignment_score_reasoning.is.null")
		.not("content", "is", null)
		.order("id", { ascending: true })
		.limit(batchSize);

	if (lastCaptionId) {
		query = query.gt("id", lastCaptionId);
	}

	const { data, error } = await query;

	if (error) {
		throw error;
	}

	const captions = (data ?? []) as CaptionAlignmentRow[];

	return {
		captions,
		nextCaptionId: captions[captions.length - 1]?.id ?? lastCaptionId,
		done: captions.length === 0,
	};
}

async function fetchCaptionBatchForStudiesScope(
	supabase: SupabaseClient,
	batchSize: number,
	lastStudyCaptionMappingId: number | null,
) {
	let mappingQuery = supabase
		.from("study_caption_mappings")
		.select("id, caption_id")
		.order("id", { ascending: true })
		.limit(batchSize);

	if (lastStudyCaptionMappingId !== null) {
		mappingQuery = mappingQuery.gt("id", lastStudyCaptionMappingId);
	}

	const { data, error } = await mappingQuery;

	if (error) {
		throw error;
	}

	const mappings = (data ?? []) as StudyCaptionMappingRow[];

	if (mappings.length === 0) {
		return {
			captions: [] as CaptionAlignmentRow[],
			nextStudyCaptionMappingId: lastStudyCaptionMappingId,
			done: true,
		};
	}

	const captionIds = Array.from(new Set(mappings.map((mapping) => mapping.caption_id)));

	const { data: captionsData, error: captionsError } = await supabase
		.from("captions")
		.select("id, content, image_id")
		.in("id", captionIds)
		.or("image_alignment_score.is.null,image_alignment_score_reasoning.is.null")
		.not("content", "is", null)
		.order("id", { ascending: true });

	if (captionsError) {
		throw captionsError;
	}

	return {
		captions: (captionsData ?? []) as CaptionAlignmentRow[],
		nextStudyCaptionMappingId: mappings[mappings.length - 1]?.id ?? lastStudyCaptionMappingId,
		done: false,
	};
}

async function generateCaptionImageAlignment(
	openAi: ReturnType<typeof createOpenAI>,
	modelId: string,
	imageDescription: string,
	captionContent: string,
) {
	const { object } = await generateObject({
		model: openAi.responses(modelId),
		maxRetries: 0,
		schema: imageAlignmentSchema,
		prompt: buildPrompt(imageDescription, captionContent),
	});

	return object;
}

async function generateCaptionImageAlignmentWithRetry(
	openAi: ReturnType<typeof createOpenAI>,
	modelId: string,
	imageDescription: string,
	captionContent: string,
	waitForRequestSlot: () => Promise<void>,
) {
	for (let attempt = 0; attempt <= DEFAULT_MAX_RETRIES; attempt += 1) {
		try {
			await waitForRequestSlot();
			return await generateCaptionImageAlignment(openAi, modelId, imageDescription, captionContent);
		} catch (error) {
			const isFinalAttempt = attempt === DEFAULT_MAX_RETRIES;
			if (!isRetryableRateLimitError(error) || isFinalAttempt) {
				throw error;
			}

			const retryDelayMs = parseRetryDelayMs(error) ?? (attempt + 1) * 5_000;
			console.warn(
				`Rate limited by OpenAI. Retrying in ${Math.ceil(retryDelayMs / 1_000)}s (attempt ${attempt + 1}/${DEFAULT_MAX_RETRIES}).`,
			);
			await wait(retryDelayMs);
		}
	}

	throw new Error("Unreachable retry state while backfilling caption image alignment");
}

async function saveCaptionImageAlignment(
	supabase: SupabaseClient,
	captionId: string,
	reasoning: ImageAlignmentReasoning,
	modifiedByUserId: string,
) {
	const { error } = await supabase
		.from("captions")
		.update(
			withUpdateAuditFields(
				{
					image_alignment_score: reasoning.alignment_score,
					image_alignment_score_reasoning: reasoning,
				},
				modifiedByUserId,
			),
		)
		.eq("id", captionId);

	if (error) {
		throw error;
	}
}

export async function backfillCaptionImageAlignment(
	options: BackfillCaptionImageAlignmentOptions = {},
) {
	if (!process.env.SUPABASE_URL) {
		throw new Error("Missing SUPABASE_URL for caption image alignment backfill");
	}

	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for caption image alignment backfill");
	}

	const openAiApiKey = process.env.OPENAI_API_KEY?.trim();
	if (!openAiApiKey) {
		throw new Error("Missing OPENAI_API_KEY for caption image alignment backfill");
	}

	const openAi = createOpenAI({
		apiKey: openAiApiKey,
	});

	const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
	const auditUserId = await requireServiceRoleAuditUserId(supabase);
	const batchSizeInput = options.batchSize ?? DEFAULT_BATCH_SIZE;
	const concurrencyInput = options.concurrency ?? DEFAULT_CONCURRENCY;
	const requestsPerMinuteInput = options.requestsPerMinute ?? DEFAULT_REQUESTS_PER_MINUTE;
	const scope = resolveScope(options.scope);
	const safeBatchSize =
		Number.isInteger(batchSizeInput) && batchSizeInput > 0 ? batchSizeInput : DEFAULT_BATCH_SIZE;
	const safeConcurrency =
		Number.isInteger(concurrencyInput) && concurrencyInput > 0
			? concurrencyInput
			: DEFAULT_CONCURRENCY;
	const safeRequestsPerMinute =
		Number.isInteger(requestsPerMinuteInput) && requestsPerMinuteInput > 0
			? requestsPerMinuteInput
			: DEFAULT_REQUESTS_PER_MINUTE;
	const batchSizeToUse = resolveBatchSize(safeBatchSize);
	const concurrencyToUse = resolveConcurrency(safeConcurrency);
	const requestsPerMinuteToUse = resolveRequestsPerMinute(safeRequestsPerMinute);
	const modelId = resolveModel();
	const waitForRequestSlot = createRequestPacer(requestsPerMinuteToUse);

	let processedCount = 0;
	let updatedCount = 0;
	let skippedBlankCaptionCount = 0;
	let skippedMissingImageDescriptionCount = 0;
	const failedIds: string[] = [];
	let lastCaptionId: string | null = null;
	let lastStudyCaptionMappingId: number | null = null;

	console.log(
		`Starting caption image alignment backfill with scope ${scope}, model ${modelId}, batch size ${batchSizeToUse}, concurrency ${concurrencyToUse}, requests/minute ${requestsPerMinuteToUse}.`,
	);

	while (true) {
		let captions: CaptionAlignmentRow[] = [];
		let done = false;

		if (scope === "studies") {
			const batch = await fetchCaptionBatchForStudiesScope(
				supabase,
				batchSizeToUse,
				lastStudyCaptionMappingId,
			);
			lastStudyCaptionMappingId = batch.nextStudyCaptionMappingId;
			captions = batch.captions;
			done = batch.done;
		} else {
			const batch = await fetchCaptionBatchForAllScope(supabase, batchSizeToUse, lastCaptionId);
			lastCaptionId = batch.nextCaptionId;
			captions = batch.captions;
			done = batch.done;
		}

		if (done) {
			break;
		}

		if (captions.length === 0) {
			continue;
		}

		const imageDescriptions = await fetchImageDescriptions(
			supabase,
			Array.from(new Set(captions.map((caption) => caption.image_id))),
		);

		await processWithConcurrency(captions, concurrencyToUse, async (caption) => {
			processedCount += 1;

			try {
				const captionContent = caption.content?.trim();
				if (!captionContent) {
					skippedBlankCaptionCount += 1;
					console.warn(`Skipping captions.id=${caption.id} because content is blank.`);
					return;
				}

				const imageDescription = imageDescriptions.get(caption.image_id)?.trim();
				if (!imageDescription) {
					skippedMissingImageDescriptionCount += 1;
					console.warn(
						`Skipping captions.id=${caption.id} because images.id=${caption.image_id} is missing image_description.`,
					);
					return;
				}

				const reasoning = await generateCaptionImageAlignmentWithRetry(
					openAi,
					modelId,
					imageDescription,
					captionContent,
					waitForRequestSlot,
				);

				await saveCaptionImageAlignment(supabase, caption.id, reasoning, auditUserId);
				updatedCount += 1;
				console.log(`Backfilled captions.id=${caption.id}`);
			} catch (error) {
				failedIds.push(caption.id);
				console.error(`Failed to backfill captions.id=${caption.id}:`, error);
			}
		});
	}

	console.log("\n\nBackfill complete.");
	console.log(`Processed ${processedCount} captions.`);
	console.log(`Updated ${updatedCount} captions.`);
	console.log(`Skipped blank captions: ${skippedBlankCaptionCount}.`);
	console.log(`Skipped missing image descriptions: ${skippedMissingImageDescriptionCount}.`);

	if (failedIds.length > 0) {
		throw new Error(`Failed to backfill image alignment for captions ids: ${failedIds.join(", ")}`);
	}
}
