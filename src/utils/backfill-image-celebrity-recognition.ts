import { createOpenAI } from "@ai-sdk/openai";
import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText } from "ai";
import { requireServiceRoleAuditUserId, withUpdateAuditFields } from "./audit-fields.ts";

type CelebrityRecognitionRow = {
	id: string;
	url: string | null;
};

const DEFAULT_MODEL = "gpt-4o-mini";
const DEFAULT_TEMPERATURE = 0.7;
const DEFAULT_BATCH_SIZE = 20;

const SYSTEM_PROMPT =
	"I am an eagle eyed humor assistant. Your job is to recognize celebrities, politicians, world leaders, and other famous people.  You also specialize in recognizing popular memes and scenes from television shows and movies.  You only respond in JSON.";

const USER_PROMPT = `Identify any famous or recognizable content in this image including people, shows, movies, locations, brands, events, popular memes, or cultural references.

Respond in JSON format:
{
  "content": [
    {
      "name": "Full name",
      "type": "celebrity" | "politician" | "cartoon_character" | "tv_show" | "movie" | "location" | "building" | "event" | "brand" | "logo" | "meme", "other",
      "confidence": 0-100,
      "description": "Brief context including character name if applicable"
    }
  ],
  "scene_context": "Overall description of what this image represents if it's from famous media or a significant event"
}

Important: 
- For actors, use type "celebrity" and include their character name in the description
- Don't create separate entries for both actor and character - combine them
- Look beyond just people - identify shows, movies, locations, brands, logos, buildings, events
- Include source material (e.g., the TV show/movie they're from)
- Only return empty array if truly nothing recognizable is found
- Lower confidence if uncertain
- Only respond in JSON format
- If you recognize nothing in the image, return an empty JSON set "{}".`;

function resolveBatchSize(batchSize: number) {
	const batchSizeEnv = Number.parseInt(process.env.CELEBRITY_RECOGNITION_BATCH_SIZE ?? "", 10);
	if (Number.isFinite(batchSizeEnv) && batchSizeEnv > 0) {
		return batchSizeEnv;
	}

	return Number.isInteger(batchSize) && batchSize > 0 ? batchSize : DEFAULT_BATCH_SIZE;
}

function resolveTemperature() {
	const temperatureEnv = Number.parseFloat(process.env.CELEBRITY_RECOGNITION_TEMPERATURE ?? "");
	if (Number.isFinite(temperatureEnv)) {
		return temperatureEnv;
	}

	return DEFAULT_TEMPERATURE;
}

function resolveModel() {
	return process.env.CELEBRITY_RECOGNITION_MODEL?.trim() || DEFAULT_MODEL;
}

function normalizeJsonResponse(rawResponse: string) {
	const trimmed = rawResponse.trim();
	if (!trimmed) {
		throw new Error("Empty celebrity recognition response returned from model");
	}

	const withoutFences = trimmed
		.replace(/^```(?:json)?/i, "")
		.replace(/```$/i, "")
		.trim();

	const firstBrace = withoutFences.indexOf("{");
	const lastBrace = withoutFences.lastIndexOf("}");
	if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
		throw new Error("No JSON object found in celebrity recognition response");
	}

	const candidate = withoutFences.slice(firstBrace, lastBrace + 1);
	const parsed = JSON.parse(candidate);
	return JSON.stringify(parsed);
}

async function generateCelebrityRecognition(
	openAi: ReturnType<typeof createOpenAI>,
	modelId: string,
	temperature: number,
	imageUrl: string,
) {
	const { text } = await generateText({
		model: openAi(modelId),
		temperature,
		system: SYSTEM_PROMPT,
		messages: [
			{
				role: "user",
				content: [
					{ type: "text", text: USER_PROMPT },
					{ type: "image", image: new URL(imageUrl) },
				],
			},
		],
	});

	return normalizeJsonResponse(text ?? "");
}

async function saveCelebrityRecognition(
	supabase: SupabaseClient,
	imageId: string,
	celebrityRecognition: string,
	modifiedByUserId: string,
) {
	const { error: updateError } = await supabase
		.from("images")
		.update(
			withUpdateAuditFields(
				{
					celebrity_recognition: celebrityRecognition,
				},
				modifiedByUserId,
			),
		)
		.eq("id", imageId);

	if (updateError) {
		throw updateError;
	}
}

export async function backfillCelebrityRecognition(batchSize = DEFAULT_BATCH_SIZE) {
	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for celebrity recognition backfill");
	}

	if (!process.env.OPENAI_API_KEY) {
		throw new Error("OPENAI_API_KEY is not set");
	}

	const openAi = createOpenAI({
		apiKey: process.env.OPENAI_API_KEY,
	});

	const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY);
	const auditUserId = await requireServiceRoleAuditUserId(supabase);
	const batchSizeToUse = resolveBatchSize(batchSize);
	const modelId = resolveModel();
	const temperature = resolveTemperature();

	let processedCount = 0;
	const failedIds: string[] = [];
	let lastId: string | null = null;

	while (true) {
		let query = supabase
			.from("images")
			.select("id, url")
			.is("celebrity_recognition", null)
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

		const images = (data ?? []) as CelebrityRecognitionRow[];

		if (images.length === 0) {
			break;
		}

		for (const image of images) {
			try {
				if (!image.url) {
					throw new Error("Image url is missing");
				}

				const recognition = await generateCelebrityRecognition(
					openAi,
					modelId,
					temperature,
					image.url,
				);
				await saveCelebrityRecognition(supabase, image.id, recognition, auditUserId);
				processedCount += 1;
				console.log(`Backfilled images.id=${image.id}`);
			} catch (err) {
				failedIds.push(image.id);
				console.error(`Failed to backfill images.id=${image.id}:`, err);
			}
		}

		lastId = images[images.length - 1]?.id ?? lastId;
	}

	console.log(`\n\nBackfill complete. Processed ${processedCount} images.\n`);

	if (failedIds.length > 0) {
		throw new Error(`Failed to backfill celebrity recognition for ids: ${failedIds.join(", ")}`);
	}
}
