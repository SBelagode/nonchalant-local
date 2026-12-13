import { createOpenAI } from "@ai-sdk/openai";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText } from "ai";
import { requireServiceRoleAuditUserId, withUpdateAuditFields } from "./audit-fields.ts";

type ImageDescriptionRow = {
	id: string;
	url: string | null;
	celebrity_recognition: string | null;
};

type BackfillImageDescriptionsOptions = {
	batchSize?: number;
	concurrency?: number;
};

const DEFAULT_MODEL = "gpt-4o-mini";
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_CONCURRENCY = 5;

const SYSTEM_PROMPT = "You an eagle eyed image description assistant.";
const USER_PROMPT_TEMPLATE = `Describe to me this picture in detail with the subject's demeanor and the image itself.

In addition, try to see how the background, if one exists, relates to the general context of the image. For example, if an image is from a movie scene and the background is relevant, you should include the context, not just describe it and by all means try all your best to understand how the background and the foreground relate, and especially if the background is a prominent building or anything worth mentioning, specifically mention what it is.

The image will likely be a picture of a person or people.

Also if you recognize that the image is from a specific show or set or a specific cultural event make sure to make note of that. 

Specifically use the following scene description for context, which may include names of celebrities, famous figures, television shows, movies, and/or popular memes:

*****************
\${celebrityRecognitionOutput} 
*****************

If the subject is not human or does not exist at all, anthropomorphize it.
Find humorous elements about the picture. Keep your response to 150 words.
In the case that this image is a place, or action described in depth to an extent that is relevant to the context.for example if the image is of an iconic building, make sure to specifically mention it.`;

function resolveBatchSize(batchSize: number) {
	const batchSizeEnv = Number.parseInt(process.env.IMAGE_DESCRIPTION_BATCH_SIZE ?? "", 10);
	if (Number.isFinite(batchSizeEnv) && batchSizeEnv > 0) {
		return batchSizeEnv;
	}

	return Number.isInteger(batchSize) && batchSize > 0 ? batchSize : DEFAULT_BATCH_SIZE;
}

function resolveConcurrency(concurrency: number) {
	const concurrencyEnv = Number.parseInt(process.env.IMAGE_DESCRIPTION_CONCURRENCY ?? "", 10);
	if (Number.isFinite(concurrencyEnv) && concurrencyEnv > 0) {
		return concurrencyEnv;
	}

	return Number.isInteger(concurrency) && concurrency > 0 ? concurrency : DEFAULT_CONCURRENCY;
}

function resolveTemperature() {
	const temperatureEnv = Number.parseFloat(process.env.IMAGE_DESCRIPTION_TEMPERATURE ?? "");
	if (Number.isFinite(temperatureEnv)) {
		return temperatureEnv;
	}

	return DEFAULT_TEMPERATURE;
}

function resolveModel() {
	return process.env.IMAGE_DESCRIPTION_MODEL?.trim() || DEFAULT_MODEL;
}

function buildUserPrompt(celebrityRecognitionOutput: string) {
	const normalized = celebrityRecognitionOutput.trim();
	return USER_PROMPT_TEMPLATE.replaceAll("${celebrityRecognitionOutput}", normalized);
}

function requireCelebrityRecognitionOutput(image: ImageDescriptionRow) {
	if (image.celebrity_recognition == null) {
		throw new Error(
			"images.celebrity_recognition must be set before backfilling image descriptions",
		);
	}

	return image.celebrity_recognition;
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

async function generateImageDescription(
	openAi: ReturnType<typeof createOpenAI>,
	modelId: string,
	temperature: number,
	imageUrl: string,
	celebrityRecognitionOutput: string,
) {
	const userPromptText = buildUserPrompt(celebrityRecognitionOutput);

	const { text } = await generateText({
		model: openAi(modelId),
		temperature,
		system: SYSTEM_PROMPT,
		messages: [
			{
				role: "user",
				content: [
					{ type: "text", text: userPromptText },
					{ type: "image", image: new URL(imageUrl) },
				],
			},
		],
	});

	const description = text?.trim();
	if (!description) {
		throw new Error("Empty image description returned from model");
	}

	return description;
}

async function saveImageDescription(
	supabase: SupabaseClient,
	imageId: string,
	imageDescription: string,
	modifiedByUserId: string,
) {
	const { error: updateError } = await supabase
		.from("images")
		.update(
			withUpdateAuditFields(
				{
					image_description: imageDescription,
				},
				modifiedByUserId,
			),
		)
		.eq("id", imageId);

	if (updateError) {
		throw updateError;
	}
}

export async function backfillImageDescriptions(
	batchSizeOrOptions: number | BackfillImageDescriptionsOptions = DEFAULT_BATCH_SIZE,
) {
	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for image description backfill");
	}

	if (!process.env.OPENAI_API_KEY) {
		throw new Error("OPENAI_API_KEY is not set");
	}

	const openAi = createOpenAI({
		apiKey: process.env.OPENAI_API_KEY,
	});

	const batchSizeInput =
		typeof batchSizeOrOptions === "number"
			? batchSizeOrOptions
			: (batchSizeOrOptions.batchSize ?? DEFAULT_BATCH_SIZE);
	const concurrencyInput =
		typeof batchSizeOrOptions === "number"
			? DEFAULT_CONCURRENCY
			: (batchSizeOrOptions.concurrency ?? DEFAULT_CONCURRENCY);

	const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY);
	const auditUserId = await requireServiceRoleAuditUserId(supabase);
	const batchSizeToUse = resolveBatchSize(batchSizeInput);
	const concurrencyToUse = resolveConcurrency(concurrencyInput);
	const modelId = resolveModel();
	const temperature = resolveTemperature();

	let processedCount = 0;
	const failedIds: string[] = [];
	let lastId: string | null = null;

	while (true) {
		let query = supabase
			.from("images")
			.select("id, url, celebrity_recognition")
			.is("image_description", null)
			.not("url", "is", null)
			.order("id", { ascending: true })
			.limit(batchSizeToUse);

		if (lastId) {
			query = query.gt("id", lastId);
		}

		const { data, error } = await query;

		if (error) {
			throw error;
		}

		const images = (data ?? []) as ImageDescriptionRow[];

		if (images.length === 0) {
			break;
		}

		await processWithConcurrency(images, concurrencyToUse, async (image) => {
			try {
				if (!image.url) {
					throw new Error("Image url is missing");
				}

				const celebrityRecognitionOutput = requireCelebrityRecognitionOutput(image);

				const description = await generateImageDescription(
					openAi,
					modelId,
					temperature,
					image.url,
					celebrityRecognitionOutput,
				);
				await saveImageDescription(supabase, image.id, description, auditUserId);
				processedCount += 1;
				console.log(`Backfilled images.id=${image.id}`);
			} catch (err) {
				failedIds.push(image.id);
				console.error(`Failed to backfill images.id=${image.id}:`, err);
			}
		});

		lastId = images[images.length - 1]?.id ?? lastId;
	}

	console.log(`\n\nBackfill complete. Processed ${processedCount} images.\n`);

	if (failedIds.length > 0) {
		throw new Error(`Failed to backfill image descriptions for ids: ${failedIds.join(", ")}`);
	}
}
