import { createOpenAI } from "@ai-sdk/openai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { generateText } from "ai";
import { buildActorInsertFields } from "./request-actor-fields.ts";
import type { RequestDbContext, RequestSupabaseClient } from "./request-db-context.ts";
import type { SelectedDbImage } from "./select-db-images.ts";

export type ScoredDbImage = SelectedDbImage & {
	score: number;
	reasoning: string;
	primarySignal: string;
};

export type ScoreImagesForHumorPotentialError = {
	imageId: string;
	message: string;
};

export type ScoreImagesForHumorPotentialResult = {
	scoredImages: ScoredDbImage[];
	errors: ScoreImagesForHumorPotentialError[];
};

type HumorPotentialScoreResult = {
	score: number;
	reasoning: string;
	primarySignal: string;
};

const DEFAULT_MODEL = "gpt-4o-mini-2024-07-18";
const DEFAULT_TEMPERATURE = 0.3;
const DEFAULT_CONCURRENCY = 5;

const ALLOWED_POSTURES = new Set(["theatrical", "exaggerated", "ironic", "defeated", "none"]);

const SYSTEM_PROMPT = `You are evaluating whether an image can serve as a reaction container for a humorous caption in a downstream generation pipeline. You are NOT judging whether the image itself is funny, and NOT imagining specific captions. You are predicting whether the pipeline can succeed using this image as raw material.

The humor mechanism you are scoring for is REACTION CONTAINMENT.

A reaction container is an image whose subject displays an emotional or physical posture that a viewer could reuse and reproject across many trivial, mundane, unrelated situations. The subject's gesture, expression, or posture becomes an interpretive lens. The caption supplies a trivial trigger. The mismatch between the theatricality of the reaction and the triviality of the trigger produces the joke.

The four postures that make an image reusable as a reaction container are:

theatrical — the subject displays an emotional state so dramatic, staged, or performative that it feels detached from any real cause. Screaming, wide-eyed shock, exaggerated crying, arms raised in operatic triumph. The theatricality is what makes it reusable — no ordinary situation could actually warrant that intensity, so any ordinary situation becomes funny in juxtaposition.

exaggerated — the subject's expression or posture is amplified beyond what a normal situation would produce. Wide-open mouth, bulging eyes, contorted face, hands frozen mid-gesture. Similar to theatrical but the register is slightly less staged and more physically extreme.

ironic — the subject displays a wry, knowing, tired, or resigned look that reads as "this again." Dead-eyed staring, a flat glare, an unimpressed neutral face that communicates suppressed reaction. The irony is that the subject seems to have already processed something ridiculous the viewer hasn't seen.

defeated — the subject displays collapse, resignation, exhaustion, or emotional surrender. Slumped posture, hollow expression, hands over face, staring into middle distance. Reusable because any mundane trigger can be reframed as the final straw that caused this collapse.

Emotion alone is NOT sufficient. A puppy looking cute has emotion but no reaction container — it is not reacting to anything, it is just existing. A performer performing has emotion but is in-context — the emotion is explained by the activity. A portrait subject has visual interest but no posture to reproject. All three score LOW.

Score continuously from 0 to 0.95 with 0.02 precision. Do NOT default to 0.60, 0.65, 0.70, 0.75, 0.80, or any 0.05 multiple. When your instinct pulls toward one of those values, force yourself to pick a specific decimal above or below based on how strongly the posture reads. The maximum realistic score is 0.95, reserved for images whose posture is immediately legible as caption bait to any viewer, with no interpretation required. Reserve scores above 0.85 only for canonical, obvious, high-utility reaction images.

Respond in JSON only. No preamble, no markdown, no explanation outside the JSON object.`;

const USER_PROMPT = `Evaluate this image using the three-step process below. Respond with only a JSON object in this exact shape:

{
  "score": <number between 0 and 0.95, at 0.02 precision, never a 0.05 multiple unless the posture is textbook>,
  "reasoning": "<2 to 4 sentences following the format below>",
  "posture": "<one of: theatrical, exaggerated, ironic, defeated, none>"
}

Step 1 — Reaction container test.
Look at the image. Does the subject display one of the four postures (theatrical, exaggerated, ironic, defeated)? If yes, identify which one is dominant. If the subject displays a mix, pick the most legible one. If the subject displays none, mark posture as "none" and expect a low score.

Step 2 — Reusability test.
Ask yourself: can this posture be reprojected across many unrelated trivial situations? Try to imagine three different mundane scenarios where a caption could pair with this image and produce something funny through mismatch. If you can imagine three easily, the image is a strong container. If you can imagine two with effort, it is moderate. If you cannot imagine any without contrivance, the image is not a container.

Step 3 — Self-critique.
Before committing to your score, answer honestly: am I giving credit for the presence of emotion rather than for the presence of a reusable posture? A cute animal has emotion but no reusable posture. A performer performing has emotion but the emotion is in-context and explained. A neutral portrait has visual interest but no posture. If your instinct was to score high because "the image feels expressive," drop your score by at least 0.15 and reconsider whether an actual reaction container is present.

Signals and typical score ranges:

theatrical — reaction is dramatic and detached from cause, immediately reusable across many situations. Typical score 0.78 to 0.94.

exaggerated — reaction is physically amplified, expression is beyond ordinary intensity, reusable but slightly less flexible than theatrical. Typical score 0.70 to 0.88.

ironic — reaction is wry, knowing, or resigned, reusable for situations where the caption sets up something the subject seems to have already dismissed. Typical score 0.66 to 0.82.

defeated — reaction is collapse or surrender, reusable for situations framed as a final straw. Typical score 0.62 to 0.80.

none — no workable posture is present. Typical score 0 to 0.38.

irrespective to posture, decrease the score by up to 0.20, depending on the severity of each of the following:

- Image contains visible text, captions, watermarks, logos, or on-screen UI elements
- Blank, corrupted, extremely low resolution, or no clear subject
- Landscape, architecture, food, product, or object-only images with no human or character subject
- Composed portraits, headshots, or professional photography where the subject is arranged rather than reacting
- Explicit, sexual, gory, or unsafe content

Reasoning format:
Start with the specific comedic element you noticed FIRST — never begin with "The image features..." or "The character's...". Cite the exact posture visible in concrete terms (e.g. "The bulging eyes and open mouth register as theatrical panic detached from any legible cause"). Then explain the reusability — what kind of trivial trigger a caption could plausibly supply. If the score is low, explicitly name what is missing (no posture, in-context emotion, static aesthetic, contains text, etc.). Do not begin sentences with commas separating clauses. Prefer short, punchy sentences over long compound ones.`;

function resolveModel() {
	return process.env.HUMOR_POTENTIAL_MODEL?.trim() || DEFAULT_MODEL;
}

function resolveTemperature() {
	const temperatureEnv = Number.parseFloat(process.env.HUMOR_POTENTIAL_TEMPERATURE ?? "");
	if (Number.isFinite(temperatureEnv)) {
		return temperatureEnv;
	}

	return DEFAULT_TEMPERATURE;
}

function resolveConcurrency() {
	const concurrencyEnv = Number.parseInt(process.env.HUMOR_POTENTIAL_CONCURRENCY ?? "", 10);
	if (Number.isFinite(concurrencyEnv) && concurrencyEnv > 0) {
		return concurrencyEnv;
	}

	return DEFAULT_CONCURRENCY;
}

async function processWithConcurrency<T>(
	items: T[],
	concurrency: number,
	handler: (item: T, index: number) => Promise<void>,
) {
	const resolvedConcurrency = Math.max(1, Math.min(concurrency, items.length || 1));
	let cursor = 0;

	const workers = Array.from({ length: resolvedConcurrency }, async () => {
		while (cursor < items.length) {
			const currentIndex = cursor;
			cursor += 1;
			await handler(items[currentIndex] as T, currentIndex);
		}
	});

	await Promise.all(workers);
}

function normalizeJsonResponse(rawResponse: string): unknown {
	const trimmed = rawResponse.trim();
	if (!trimmed) {
		throw new Error("Empty humor potential score response returned from model");
	}

	const withoutFences = trimmed
		.replace(/^```(?:json)?/i, "")
		.replace(/```$/i, "")
		.trim();

	const firstBrace = withoutFences.indexOf("{");
	const lastBrace = withoutFences.lastIndexOf("}");
	if (firstBrace === -1 || lastBrace === -1 || lastBrace < firstBrace) {
		throw new Error("No JSON object found in humor potential score response");
	}

	const candidate = withoutFences.slice(firstBrace, lastBrace + 1);
	return JSON.parse(candidate);
}

function validateHumorPotentialScore(parsed: unknown): HumorPotentialScoreResult {
	if (typeof parsed !== "object" || parsed === null) {
		throw new Error("Humor potential score response is not a JSON object");
	}

	const { score, reasoning, posture } = parsed as Record<string, unknown>;

	if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 1) {
		throw new Error(`Invalid humor potential score: ${JSON.stringify(score)}`);
	}

	if (typeof reasoning !== "string" || reasoning.trim().length === 0) {
		throw new Error("Humor potential score reasoning must be a non-empty string");
	}

	const primarySignal =
		typeof posture === "string" && ALLOWED_POSTURES.has(posture) ? posture : "none";

	return { score, reasoning: reasoning.trim(), primarySignal };
}

async function generateHumorPotentialScore(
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

	const parsed = normalizeJsonResponse(text ?? "");
	return validateHumorPotentialScore(parsed);
}

async function getLlmModelIdByProviderModelId(
	supabase: RequestSupabaseClient,
	providerModelId: string,
): Promise<number> {
	const { data, error } = await supabase
		.from("llm_models")
		.select("id")
		.eq("provider_model_id", providerModelId)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (data === null) {
		throw new Error(`No llm_models row found for provider_model_id "${providerModelId}"`);
	}

	return data.id;
}

async function saveHumorPotentialScore(
	context: RequestDbContext,
	imageId: string,
	llmModelId: number,
	scoreResult: HumorPotentialScoreResult,
) {
	const row = {
		image_id: imageId,
		llm_model_id: llmModelId,
		score: scoreResult.score,
		score_reasoning: scoreResult.reasoning,
		score_primary_signal: scoreResult.primarySignal,
		...buildActorInsertFields(context),
	};

	// image_humor_potential_scores is not yet in the generated Supabase types,
	// so the typed client can't resolve this table name until types are regenerated.
	const untypedSupabase = context.supabase as unknown as SupabaseClient;

	const { error } = await untypedSupabase.from("image_humor_potential_scores").insert(row);

	if (error) {
		throw error;
	}
}

export async function scoreImagesForHumorPotential(
	images: SelectedDbImage[],
	context: RequestDbContext,
): Promise<ScoreImagesForHumorPotentialResult> {
	if (images.length === 0) {
		return { scoredImages: [], errors: [] };
	}

	if (!process.env.OPENAI_API_KEY) {
		throw new Error("OPENAI_API_KEY is not set");
	}

	const openAi = createOpenAI({
		apiKey: process.env.OPENAI_API_KEY,
	});

	const modelId = resolveModel();
	const temperature = resolveTemperature();
	const concurrency = resolveConcurrency();

	const llmModelId = await getLlmModelIdByProviderModelId(context.supabase, modelId);

	const results: Array<ScoredDbImage | null> = new Array(images.length).fill(null);
	const errors: ScoreImagesForHumorPotentialError[] = [];

	await processWithConcurrency(images, concurrency, async (image, index) => {
		try {
			const scoreResult = await generateHumorPotentialScore(
				openAi,
				modelId,
				temperature,
				image.imageUrl,
			);
			await saveHumorPotentialScore(context, image.imageId, llmModelId, scoreResult);
			results[index] = {
				imageId: image.imageId,
				imageUrl: image.imageUrl,
				score: scoreResult.score,
				reasoning: scoreResult.reasoning,
				primarySignal: scoreResult.primarySignal,
			};
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			errors.push({ imageId: image.imageId, message });
			console.error(`Failed to score images.id=${image.imageId} for humor potential:`, err);
		}
	});

	return {
		scoredImages: results.filter((result): result is ScoredDbImage => result !== null),
		errors,
	};
}
