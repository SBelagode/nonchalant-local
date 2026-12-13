import { type GoogleGenerativeAIProvider, createGoogleGenerativeAI } from "@ai-sdk/google";
import { type OpenAIProvider, createOpenAI } from "@ai-sdk/openai";
import { type XaiProvider, createXai } from "@ai-sdk/xai";
import { type LanguageModelV1, generateObject } from "ai";
import { z } from "zod";
import type { PipelineStepSnapshot } from "../types/caption-jobs";
import {
	getAllCaptionExamplesText,
	getRandomCaptionExamplesText,
} from "~/utils/get-caption-examples";
import {
	formatCommunityContextsText,
	getAllCommunityContextsTextForContext,
	getRandomCommunityContextsText,
	getRelevantCommunityContextsForContext,
} from "~/utils/get-community-contexts";
import { getHumorFlavorStepTypeById } from "~/utils/get-humor-flavor-step-type";
import { getHumorFlavorStepById } from "~/utils/get-humor-flavor-steps";
import { getImageForContext } from "~/utils/get-image";
import { getLlmInputType } from "~/utils/get-llm-input-type";
import { getLlmModel } from "~/utils/get-llm-model";
import { getLlmOutputType } from "~/utils/get-llm-output-type";
import { getLlmProvider } from "~/utils/get-llm-provider";
import {
	getSidechatPostsFromLastDaysText,
	getSidechatPostsFromLastHoursText,
} from "~/utils/get-sidechat-posts";

import {
	getStudentBrainOutputText,
	getTopByVelocityText,
	getTopByVolumeText,
	getRecentlyAddedText,
	getActiveMemoriesText,
	getPersistentMemoriesText,
	getDormantMemoriesText,
} from "~/utils/get-student-brain-output";

import { getAllTermsText, getRandomTermsText } from "~/utils/get-terms";
import { getUserByJwt } from "~/utils/get-user";
import { insertLlmModelResponseForContext } from "~/utils/insert-llm-model-response";
import { type RequestDbContext, createRequestDbContext } from "~/utils/request-db-context";
import {
	updateCelebrityRecognitionOnImageForContext,
	updateEmbeddingsOnImageForContext,
	updateImageDescriptionOnImageForContext,
} from "~/utils/update-image";
import { validateUuid } from "~/utils/validate-uuid";
import { isLocalMode } from "~/local/config";
import { localModelImage } from "~/local/image-upload";
import {
	assertModelAvailable,
	isModelNotFound,
	rememberUnavailableModel,
	resolveModelOverride,
} from "~/local/model-overrides";
import { summarizeError } from "~/utils/summarize-error";
import {
	CONTEXT_PLACEHOLDER,
	creativeDirectionBlock,
	directionRoleFor,
	labelledContext,
} from "~/utils/creative-direction";

const HUMOR_FLAVOR_STEP_TYPE_SLUG_CELEBRITY_RECOGNITION = "celebrity-recognition";
const HUMOR_FLAVOR_STEP_TYPE_SLUG_IMAGE_DESCRIPTION = "image-description";

function formatTopicsText(topics: string[]): string {
	if (topics.length === 0) {
		return "No topics provided.";
	}

	return topics.map((topic) => `- ${topic}`).join("\n");
}

export async function makePipelineStepRequest(
	jwt: string,
	humorFlavorId: number,
	humorFlavorStepId: number,
	imageId: string,
	captionRequestId: number,
	llmPromptChainId: number,
	previousStepOutputs: string[],
	topics: string[] = [],
): Promise<{ result: string; llmModelResponseId: string | null }> {
	const user = await getUserByJwt(jwt);
	const context = createRequestDbContext({
		type: "user",
		userId: user.id,
		token: jwt,
	});

	return makePipelineStepRequestForContext(
		context,
		humorFlavorId,
		humorFlavorStepId,
		imageId,
		captionRequestId,
		llmPromptChainId,
		previousStepOutputs,
		topics,
	);
}

export async function makePipelineStepRequestForContext(
	context: RequestDbContext,
	humorFlavorId: number,
	humorFlavorStepId: number,
	imageId: string,
	captionRequestId: number,
	llmPromptChainId: number,
	previousStepOutputs: string[],
	topics: string[] = [],
	options: {
		snapshot?: PipelineStepSnapshot;
		abortSignal?: AbortSignal;
		// The job's own copy of the context. undefined means none was taken (older jobs), so
		// the image row is read as before.
		additionalContext?: string | null;
		// The step's position (0-based) and whether it writes the captions. With a context
		// snapshot, text-only steps after the image analysis get the context as creative
		// direction (see creative-direction.ts).
		stepIndex?: number;
		finalStep?: boolean;
	} = {},
): Promise<{ result: string; llmModelResponseId: string | null }> {
	const LLM_PROVIDER_OPEN_AI = "OpenAI";
	const LLM_PROVIDER_XAI = "xAI";
	const LLM_PROVIDER_GOOGLE = "Google";

	const openAi: OpenAIProvider = createOpenAI({
		apiKey: process.env.OPENAI_API_KEY,
	});

	const xai: XaiProvider = createXai({
		apiKey: process.env.XAI_API_KEY,
	});

	const google: GoogleGenerativeAIProvider = createGoogleGenerativeAI({
		apiKey: process.env.GOOGLE_AI_API_KEY,
	});

	const validatedImageId = await validateUuid(imageId);

	let image = await getImageForContext(validatedImageId, context);
	const imageUrl = image.url;

	options.abortSignal?.throwIfAborted();
	const humorFlavorStep =
		options.snapshot?.step ?? (await getHumorFlavorStepById(humorFlavorStepId));
	const humorFlavorStepTypeId: number = humorFlavorStep.humor_flavor_step_type_id;
	const humorFlavorStepType =
		options.snapshot?.stepType ?? (await getHumorFlavorStepTypeById(humorFlavorStepTypeId));

	// celebrity_recognition and image_description are cached on the image and shared by every
	// flavor and job. A step whose prompt includes the context produces a context-specific
	// result, so it neither reads nor writes that shared cache. (Flavor 101's celebrity step
	// does this; flavor 69's does not.)
	const llmInputType =
		options.snapshot?.inputType ?? (await getLlmInputType(humorFlavorStep.llm_input_type_id));
	// Only the job's snapshot is used as direction; older jobs without one behave as before.
	const directionRole = directionRoleFor({
		userPrompt: humorFlavorStep.llm_user_prompt ?? "",
		inputType: llmInputType.slug,
		stepIndex: options.stepIndex,
		finalStep: options.finalStep,
		context: options.additionalContext,
	});
	const contextDependent =
		(humorFlavorStep.llm_user_prompt ?? "").includes(CONTEXT_PLACEHOLDER) || directionRole !== null;

	// The model that will actually run, after any local override. Its own row id is recorded.
	const configuredModel =
		options.snapshot?.model ?? (await getLlmModel(humorFlavorStep.llm_model_id));
	const { model: llmModel, overridden } = await resolveModelOverride(
		configuredModel as never,
		context.supabase,
	);
	const llmModelId: number = llmModel.id;
	// A cached result was produced by the configured model, so an overridden step neither reads
	// nor writes the shared image caches, just like a context-dependent step.
	const useSharedCache = !contextDependent && !overridden;

	if (
		useSharedCache &&
		humorFlavorStepType.slug == HUMOR_FLAVOR_STEP_TYPE_SLUG_CELEBRITY_RECOGNITION &&
		image.celebrity_recognition != null
	) {
		return { result: image.celebrity_recognition, llmModelResponseId: null };
	}

	if (
		useSharedCache &&
		humorFlavorStepType.slug == HUMOR_FLAVOR_STEP_TYPE_SLUG_IMAGE_DESCRIPTION &&
		image.image_description != null
	) {
		return { result: image.image_description, llmModelResponseId: null };
	}

	if (image.embedding == null && image.image_description != null) {
		await updateEmbeddingsOnImageForContext(context, imageId);
		image = await getImageForContext(validatedImageId, context);
	}

	const systemPromptText: string | null = humorFlavorStep.llm_system_prompt ?? null;
	const userPromptTextValue: string | null = humorFlavorStep.llm_user_prompt ?? null;

	if (!systemPromptText) {
		throw new Error(`System prompt missing for humor flavor step ${humorFlavorStepId}`);
	}

	if (!userPromptTextValue) {
		throw new Error(`User prompt missing for humor flavor step ${humorFlavorStepId}`);
	}

	let userPromptText: string = userPromptTextValue;

	userPromptText = userPromptText.replaceAll("${topics}", formatTopicsText(topics));

	userPromptText = userPromptText.replace(/\$\{step(\d+)Output\}/g, (_, stepNumberStr) => {
		const stepIndex = Number.parseInt(stepNumberStr, 10) - 1;
		const replacement = previousStepOutputs[stepIndex];
		if (replacement === undefined) {
			throw new Error(`No output found for step${stepNumberStr}Output`);
		}
		return replacement;
	});

	let imageDescription = "No image description available.";
	if (image.image_description) {
		imageDescription = image.image_description;
	}
	userPromptText = userPromptText.replaceAll("${imageDescription}", imageDescription);

	let imageAdditionalContext = "No additional context available.";
	const savedContext =
		options.additionalContext !== undefined ? options.additionalContext : image.additional_context;
	if (savedContext) {
		// In a text-only step the person's context is labelled as creative direction.
		imageAdditionalContext =
			directionRole === "label" ? labelledContext(savedContext) : savedContext;
	}
	userPromptText = userPromptText.replaceAll("${imageAdditionalContext}", imageAdditionalContext);

	if (userPromptText.includes("${allCommunityContexts}")) {
		const allCommunityContextsText = await getAllCommunityContextsTextForContext(context);
		userPromptText = userPromptText.replaceAll("${allCommunityContexts}", allCommunityContextsText);
	}

	if (userPromptText.includes("${allTerms}")) {
		const allTermsText = await getAllTermsText();
		userPromptText = userPromptText.replaceAll("${allTerms}", allTermsText);
	}

	const tenRandomTerms: string = await getRandomTermsText(10);
	userPromptText = userPromptText.replaceAll("${tenRandomTerms}", tenRandomTerms);

	const tenRandomCommunityContexts: string = await getRandomCommunityContextsText(10);
	userPromptText = userPromptText.replaceAll(
		"${tenRandomCommunityContexts}",
		tenRandomCommunityContexts,
	);

	let fiveRelevantCommunityContextsText = "No embeddings, must complete description step";

	if (image.embedding != null) {
		const fiveRelevantCommunityContexts = await getRelevantCommunityContextsForContext(
			imageId,
			5,
			context,
		);

		if (fiveRelevantCommunityContexts.length > 0) {
			fiveRelevantCommunityContextsText = formatCommunityContextsText(
				fiveRelevantCommunityContexts,
			);
		}
	}

	userPromptText = userPromptText.replaceAll(
		"${fiveRelevantCommunityContexts}",
		fiveRelevantCommunityContextsText,
	);

	if (userPromptText.includes("${allCaptionExamples}")) {
		const allCaptionExamplesText = await getAllCaptionExamplesText();
		userPromptText = userPromptText.replaceAll("${allCaptionExamples}", allCaptionExamplesText);
	}

	const tenRandomCaptionExamples: string = await getRandomCaptionExamplesText(10);
	userPromptText = userPromptText.replaceAll(
		"${tenRandomCaptionExamples}",
		tenRandomCaptionExamples,
	);

	if (userPromptText.includes("${sidechatFromLast6Hours}")) {
		const sidechatFromLast6HoursText = await getSidechatPostsFromLastHoursText(6);
		userPromptText = userPromptText.replaceAll(
			"${sidechatFromLast6Hours}",
			sidechatFromLast6HoursText,
		);
	}

	if (userPromptText.includes("${sidechatFromLast24Hours}")) {
		const sidechatFromLast24HoursText = await getSidechatPostsFromLastHoursText(24);
		userPromptText = userPromptText.replaceAll(
			"${sidechatFromLast24Hours}",
			sidechatFromLast24HoursText,
		);
	}

	if (userPromptText.includes("${sidechatFromLast7Days}")) {
		const sidechatFromLast7DaysText = await getSidechatPostsFromLastDaysText(7);
		userPromptText = userPromptText.replaceAll(
			"${sidechatFromLast7Days}",
			sidechatFromLast7DaysText,
		);
	}

	if (userPromptText.includes("${sidechatFromLast30Days}")) {
		const sidechatFromLast30DaysText = await getSidechatPostsFromLastDaysText(30);
		userPromptText = userPromptText.replaceAll(
			"${sidechatFromLast30Days}",
			sidechatFromLast30DaysText,
		);
	}

	if (userPromptText.includes("${studentBrainOutput}")) {
		const studentBrainOutputText = await getStudentBrainOutputText();
		userPromptText = userPromptText.replaceAll("${studentBrainOutput}", studentBrainOutputText);
	}

	if (userPromptText.includes("${topByVelocity}")) {
		const topByVelocityText = await getTopByVelocityText();
		userPromptText = userPromptText.replaceAll("${topByVelocity}", topByVelocityText);
	}

	if (userPromptText.includes("${topByVolume}")) {
		const topByVolumeText = await getTopByVolumeText();
		userPromptText = userPromptText.replaceAll("${topByVolume}", topByVolumeText);
	}

	if (userPromptText.includes("${recentlyAdded}")) {
		const recentlyAddedText = await getRecentlyAddedText();
		userPromptText = userPromptText.replaceAll("${recentlyAdded}", recentlyAddedText);
	}

	if (userPromptText.includes("${activeMemories}")) {
		const activeMemoriesText = await getActiveMemoriesText();
		userPromptText = userPromptText.replaceAll("${activeMemories}", activeMemoriesText);
	}

	if (userPromptText.includes("${persistentMemories}")) {
		const persistentMemoriesText = await getPersistentMemoriesText();
		userPromptText = userPromptText.replaceAll("${persistentMemories}", persistentMemoriesText);
	}

	if (userPromptText.includes("${dormantMemories}")) {
		const dormantMemoriesText = await getDormantMemoriesText();
		userPromptText = userPromptText.replaceAll("${dormantMemories}", dormantMemoriesText);
	}

	userPromptText = userPromptText.replace(
		/\$\{startRandomizeLines\}([\s\S]*?)\$\{endRandomizeLines\}/g,
		(_, content) => {
			const lines = content
				.split(/\r?\n/)
				.map((line: string) => line.trim())
				.filter((line: string) => line.length > 0);

			if (lines.length === 0) {
				throw new Error("No lines found in randomize lines block");
			}

			for (let index = lines.length - 1; index > 0; index -= 1) {
				const swapIndex = Math.floor(Math.random() * (index + 1));
				const temp = lines[index];
				lines[index] = lines[swapIndex];
				lines[swapIndex] = temp;
			}

			return lines.join("\n");
		},
	);

	// Last, so no placeholder replacement above can read or change the person's text.
	if (directionRole === "plan" || directionRole === "write") {
		userPromptText += creativeDirectionBlock(options.additionalContext as string, directionRole);
	}

	const llmProvider =
		options.snapshot?.provider ?? (await getLlmProvider(llmModel.llm_provider_id));
	const providerModelId: string = llmModel.provider_model_id;
	// Fails fast, as a permanent error, if the provider recently said this model does not exist.
	assertModelAvailable(llmProvider.name, providerModelId);

	let model: LanguageModelV1;

	if (llmProvider.name == LLM_PROVIDER_OPEN_AI) {
		model = openAi(providerModelId);
	}

	if (llmProvider.name == LLM_PROVIDER_XAI) {
		model = xai(providerModelId);
	}

	if (llmProvider.name == LLM_PROVIDER_GOOGLE) {
		model = google(providerModelId);
	}

	const llmTemperature = humorFlavorStep.llm_temperature;

	let llmRequestResult = null;


	const llmOutputTypeId = humorFlavorStep.llm_output_type_id;
	const llmOutputType = options.snapshot?.outputType ?? (await getLlmOutputType(llmOutputTypeId));

	const start = performance.now();

	try {
		let useMessagesFormat = true;

		if (llmInputType.slug === "text-only") {
			useMessagesFormat = false;
		} else if (llmInputType.slug === "image-and-text") {
			useMessagesFormat = true;
		} else {
			throw new Error("Invalid llm input type");
		}

		// Local storage is private: the model receives the image bytes, not a URL.
		const imagePart = !useMessagesFormat
			? null
			: isLocalMode()
				? { type: "image" as const, ...(await localModelImage(imageUrl)) }
				: { type: "image" as const, image: new URL(imageUrl) };

		let outputSchema = null;

		if (llmOutputType.slug === "string") {
			outputSchema = z.object({
				result: z.string(),
			});
		} else if (llmOutputType.slug === "array") {
			outputSchema = z.object({
				result: z.array(z.string()),
			});
		} else {
			throw new Error("Invalid llm output type");
		}

		llmRequestResult = await generateObject({
			...(options.abortSignal ? { abortSignal: options.abortSignal, maxRetries: 0 } : {}),
			model: model,
			temperature: llmTemperature,
			schema: outputSchema,
			system: systemPromptText,
			...(useMessagesFormat
				? {
						messages: [
							{
								role: "user",
								content: [
									{ type: "text", text: userPromptText },
									imagePart,
								],
							},
						],
					}
				: {
						prompt: userPromptText,
					}),
		});

		const end = performance.now();
		options.abortSignal?.throwIfAborted();

		const processingTimeMilliseconds: number = (end - start) / 1000;
		const processingTimeSeconds: number = Number.parseFloat(processingTimeMilliseconds.toFixed(0));

		const { result } = llmRequestResult.object;

		const resultAsJson = Array.isArray(result) ? JSON.stringify(result, null, 2) : result;

		if (
			useSharedCache &&
			humorFlavorStepType.slug == HUMOR_FLAVOR_STEP_TYPE_SLUG_CELEBRITY_RECOGNITION
		) {
			const image = await getImageForContext(validatedImageId, context);

			if (image.celebrity_recognition != null) {
				return { result: image.celebrity_recognition, llmModelResponseId: null };
			} else {
				await updateCelebrityRecognitionOnImageForContext(context, imageId, resultAsJson);
			}
		}

		if (
			useSharedCache &&
			humorFlavorStepType.slug == HUMOR_FLAVOR_STEP_TYPE_SLUG_IMAGE_DESCRIPTION
		) {
			const image = await getImageForContext(validatedImageId, context);

			if (image.image_description != null) {
				return { result: image.image_description, llmModelResponseId: null };
			} else {
				await updateImageDescriptionOnImageForContext(context, imageId, resultAsJson);
				await updateEmbeddingsOnImageForContext(context, imageId);
			}
		}

		const llmModelResponse = await insertLlmModelResponseForContext(
			context,
			processingTimeSeconds,
			llmModelId,
			captionRequestId,
			systemPromptText,
			userPromptText,
			humorFlavorId,
			resultAsJson,
			llmTemperature,
			llmPromptChainId,
			humorFlavorStepId,
		);

		return { result: resultAsJson, llmModelResponseId: llmModelResponse?.id ?? null };
	} catch (error) {
		if (isModelNotFound(error)) rememberUnavailableModel(llmProvider.name, providerModelId);
		// Provider errors carry the full request (prompt and image), so local logs get a summary.
		if (isLocalMode()) console.error("Pipeline step failed", summarizeError(error));
		else console.error(error);

		throw error;
	}
}
