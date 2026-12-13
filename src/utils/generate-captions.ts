import { createError } from "h3";
import { getHumorFlavorMix } from "~/utils/get-humor-flavor-mix";
import { getHumorFlavorSteps } from "~/utils/get-humor-flavor-steps";
import { getImageForContext } from "~/utils/get-image";
import { insertCaptionRequestForContext } from "~/utils/insert-caption-request";
import { insertCaptionsForContext } from "~/utils/insert-captions";
import { insertLlmPromptChainForContext } from "~/utils/insert-llm-prompt-chain";
import { insertStudyCaptionMappingsForContext } from "~/utils/insert-study-caption-mappings";
import { makePipelineStepRequestForContext } from "~/utils/make-pipeline-step-request";
import type { RequestDbContext } from "./request-db-context";

export type GenerateCaptionsInput = {
	imageId: string;
	studyId?: number | null;
	humorFlavorId?: number | null;
	topics?: unknown;
};

export function normalizeCaptionTopics(topics: unknown): string[] {
	if (topics == null) {
		return [];
	}

	if (!Array.isArray(topics)) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "Invalid topics in POST body",
		});
	}

	return topics
		.map((topic) => {
			if (typeof topic !== "string") {
				throw createError({
					statusCode: 400,
					statusMessage: "Bad Request",
					message: "Invalid topics in POST body",
				});
			}

			return topic.trim();
		})
		.filter((topic) => topic.length > 0);
}

export async function generateCaptionsForImageForContext(
	context: RequestDbContext,
	input: GenerateCaptionsInput,
) {
	const { imageId, studyId, humorFlavorId, topics } = input;

	if (imageId == null) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "Missing imageId in POST body",
		});
	}

	const normalizedStudyId = studyId == null ? null : Number(studyId);
	if (studyId != null && Number.isNaN(normalizedStudyId)) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "Missing or invalid studyId in POST body",
		});
	}

	const normalizedHumorFlavorId = humorFlavorId == null ? null : Number(humorFlavorId);
	if (humorFlavorId != null && Number.isNaN(normalizedHumorFlavorId)) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "Missing or invalid humorFlavorId in POST body",
		});
	}

	const normalizedTopics = normalizeCaptionTopics(topics);

	await getImageForContext(imageId, context);

	const captionRequest = await insertCaptionRequestForContext(context, imageId);
	const captionRequestId = captionRequest.id;

	const humorFlavorMix =
		normalizedHumorFlavorId != null
			? [{ humor_flavor_id: normalizedHumorFlavorId, caption_count: null }]
			: await getHumorFlavorMix();

	const response = [];

	await Promise.all(
		humorFlavorMix.map(async (humorFlavorMixRow) => {
			const previousStepOutputs = [];

			const flavorId: number = Number(humorFlavorMixRow.humor_flavor_id);
			const llmPromptChain = await insertLlmPromptChainForContext(context, captionRequestId);
			const llmPromptChainId: number = llmPromptChain.id;

			const humorFlavorSteps = await getHumorFlavorSteps(flavorId);

			let result: string = null;

			for (const humorFlavorStep of humorFlavorSteps) {
				try {
					const stepResult = await makePipelineStepRequestForContext(
						context,
						flavorId,
						humorFlavorStep.id,
						imageId,
						captionRequestId,
						llmPromptChainId,
						previousStepOutputs,
						normalizedTopics,
					);
					result = stepResult.result;
				} catch (error: unknown) {
					console.error("Error making pipeline step request:", error);
					const e = error as Partial<{
						statusCode: number;
						statusMessage: string;
						message: string;
						data: unknown;
					}> &
						Error;
					throw createError({
						statusCode: e?.statusCode || 502,
						statusMessage: e?.statusMessage || "Bad Gateway",
						message: e?.message || "LLM step failed",
						data: e?.data,
					});
				}

				previousStepOutputs.push(result);
			}

			if (!result) {
				throw createError({
					statusCode: 502,
					statusMessage: "Bad Gateway",
					message: "No result returned from LLM",
				});
			}

			const captionCountValue = humorFlavorMixRow.caption_count;
			const captionCount =
				captionCountValue == null || Number.isNaN(Number(captionCountValue))
					? null
					: Number(captionCountValue);

			const firstXNumberOfCaptions = prepareGeneratedCaptions(result, captionCount);

			try {
				const inserted = await insertCaptionsForContext(
					context,
					firstXNumberOfCaptions,
					imageId,
					flavorId,
					captionRequestId,
					llmPromptChainId,
					normalizedStudyId != null,
				);
				if (normalizedStudyId != null && Array.isArray(inserted) && inserted.length > 0) {
					try {
						const captionIds = inserted.map((caption) => caption.id);
						await insertStudyCaptionMappingsForContext(context, normalizedStudyId, captionIds);
					} catch (error: unknown) {
						console.error("Error inserting study caption mappings:", error);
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
							message: e?.message || "Error inserting study caption mappings",
							data: e?.data,
						});
					}
				}
				response.push(...inserted);
			} catch (error: unknown) {
				console.error("Error inserting captions:", error);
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
					message: e?.message || "Error inserting captions",
					data: e?.data,
				});
			}
		}),
	);

	if (humorFlavorMix.length > 1) {
		return shuffleWithNoAdjacentDuplicates(response);
	}

	return response;
}

export function prepareGeneratedCaptions(result: string, captionCount: number | null): string[] {
	const captions = shuffleArray(
		parseCaptionResult(result).map((caption) => cleanCaption(caption.replace(/^\d+\.\s*/, ""))),
	);
	return captionCount == null ? captions : captions.slice(0, captionCount);
}

function cleanCaption(caption: string): string {
	let cleanedCaption = caption.trim();

	cleanedCaption = cleanedCaption.replace(/^caption\s*\d+\s*[:.)-]?\s*/i, "");
	cleanedCaption = cleanedCaption.replace(/^\d+\s*[:.)-]\s*/, "");

	if (cleanedCaption.startsWith('"') && cleanedCaption.endsWith('"') && cleanedCaption.length > 1) {
		cleanedCaption = cleanedCaption.slice(1, -1).trim();
	}

	cleanedCaption = cleanedCaption.replace(/""/g, '"');

	return cleanedCaption;
}

function parseCaptionResult(result: string | string[]): string[] {
	if (Array.isArray(result)) {
		return result;
	}

	try {
		const parsed = JSON.parse(result);
		if (Array.isArray(parsed)) {
			return parsed.map((caption) => String(caption));
		}
	} catch {
		// Fall through to plain-text parsing for older/non-JSON prompt outputs.
	}

	const normalized = result.trim();
	if (!normalized) {
		return [];
	}

	const labeledCaptions = Array.from(
		normalized.matchAll(
			/(?:^|\n)\s*(?:caption\s*\d+|\d+)\s*[:.)-]\s*([\s\S]*?)(?=(?:\n\s*(?:caption\s*\d+|\d+)\s*[:.)-]\s*)|$)/gi,
		),
	)
		.map((match) => match[1]?.trim())
		.filter((caption): caption is string => Boolean(caption));

	if (labeledCaptions.length > 0) {
		return labeledCaptions;
	}

	return normalized
		.split(/\n+/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

function shuffleWithNoAdjacentDuplicates(items, maxRetries = 100) {
	function fisherYatesShuffle(array) {
		const arr = [...array];
		for (let i = arr.length - 1; i > 0; i--) {
			const j = Math.floor(Math.random() * (i + 1));
			[arr[i], arr[j]] = [arr[j], arr[i]];
		}
		return arr;
	}

	function hasAdjacentDuplicates(array) {
		for (let i = 1; i < array.length; i++) {
			if (array[i].humor_flavor_id === array[i - 1].humor_flavor_id) {
				return true;
			}
		}
		return false;
	}

	let attempt = 0;
	let shuffled: typeof items;

	while (attempt < maxRetries) {
		shuffled = fisherYatesShuffle(items);
		if (!hasAdjacentDuplicates(shuffled)) {
			return shuffled;
		}
		attempt++;
	}

	console.warn(
		"Could not resolve adjacent duplicates after max retries. Returning best-effort shuffle.",
	);
	return shuffled;
}

function shuffleArray(array) {
	for (let i = array.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[array[i], array[j]] = [array[j], array[i]];
	}
	return array;
}
