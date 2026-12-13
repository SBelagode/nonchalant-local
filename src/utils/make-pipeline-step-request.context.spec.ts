/* eslint-disable @typescript-eslint/no-explicit-any */
// Each step uses the job's own context copy, context-dependent steps skip the shared image
// caches, and in local mode the model receives image bytes instead of a URL.
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock("ai");
jest.mock("./validate-uuid", () => ({ validateUuid: async (id: string) => id }));
jest.mock("./get-image");
jest.mock("./insert-llm-model-response", () => ({
	insertLlmModelResponseForContext: jest.fn(async () => ({ id: "response-1" })),
}));
jest.mock("./update-image");
jest.mock("./get-terms", () => ({ getRandomTermsText: async () => "", getAllTermsText: async () => "" }));
jest.mock("./get-caption-examples", () => ({
	getRandomCaptionExamplesText: async () => "",
	getAllCaptionExamplesText: async () => "",
}));
jest.mock("./get-community-contexts", () => ({
	getRandomCommunityContextsText: async () => "",
	getAllCommunityContextsTextForContext: async () => "",
	getRelevantCommunityContextsForContext: async () => [],
	formatCommunityContextsText: () => "",
}));
jest.mock("./get-sidechat-posts");
jest.mock("./get-user");
jest.mock("@ai-sdk/openai", () => ({ createOpenAI: jest.fn(() => jest.fn(() => "openai-model")) }));
jest.mock("@ai-sdk/xai", () => ({ createXai: jest.fn(() => jest.fn(() => "xai-model")) }));
jest.mock("@ai-sdk/google", () => ({
	createGoogleGenerativeAI: jest.fn(() => jest.fn(() => "google-model")),
}));
let mockLocal = false;
const mockModelImage = jest.fn(async () => ({ image: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" }));
let mockOverrides = new Map<string, string>();
jest.mock("../local/config", () => ({
	isLocalMode: () => mockLocal,
	localConfig: () => ({ modelOverrides: mockOverrides }),
}));
jest.mock("../local/image-upload", () => ({ localModelImage: (...args: unknown[]) => mockModelImage(...args) }));

import { generateObject } from "ai";
import { getImageForContext } from "./get-image";
import { insertLlmModelResponseForContext } from "./insert-llm-model-response";
import { makePipelineStepRequestForContext } from "./make-pipeline-step-request";
import {
	updateCelebrityRecognitionOnImageForContext,
	updateImageDescriptionOnImageForContext,
} from "./update-image";

const imageId = "123e4567-e89b-12d3-a456-426614174000";
const context = { type: "user", userId: "user-1", supabase: {} } as any;
const image = {
	id: imageId,
	url: "http://127.0.0.1:4020/local-images/content/abc",
	additional_context: "Saved later, must not be used",
	celebrity_recognition: "Cached celebrity result",
	image_description: "Cached description",
	embedding: "[0]",
};
const snapshotFor = (slug: string, prompt: string, input = "image-and-text") => ({
	step: { id: 1, humor_flavor_step_type_id: 1, llm_model_id: 1, llm_system_prompt: "system",
		llm_user_prompt: prompt, llm_temperature: 0.5, llm_input_type_id: 1, llm_output_type_id: 1 },
	stepType: { slug },
	model: { llm_provider_id: 1, provider_model_id: "gpt-test" },
	provider: { name: "OpenAI" },
	inputType: { slug: input },
	outputType: { slug: "string" },
}) as any;
const run = (snapshot: any, additionalContext?: string | null) =>
	makePipelineStepRequestForContext(context, 1, 1, imageId, 2, 3, [], [], {
		snapshot,
		...(additionalContext === undefined ? {} : { additionalContext }),
	});
const prompt = () => (generateObject as any).mock.calls[0][0].messages[0].content[0].text;

describe("pipeline step context", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockLocal = false;
		(getImageForContext as any).mockResolvedValue({ ...image });
		(generateObject as any).mockResolvedValue({ object: { result: "fresh result" } });
	});

	it("uses the job's snapshot instead of the current image row", async () => {
		await run(snapshotFor("general", "Context: ${imageAdditionalContext}"), "Exam week");
		expect(prompt()).toBe("Context: Exam week");
	});

	it("uses no context when the snapshot is a cleared (null) context", async () => {
		await run(snapshotFor("general", "Context: ${imageAdditionalContext}"), null);
		expect(prompt()).toBe("Context: No additional context available.");
	});

	it("falls back to the image row for older jobs without a snapshot", async () => {
		await run(snapshotFor("general", "Context: ${imageAdditionalContext}"));
		expect(prompt()).toBe("Context: Saved later, must not be used");
	});

	it("a context-dependent celebrity step ignores and never writes the shared cache", async () => {
		const result = await run(
			snapshotFor("celebrity-recognition", "Who is this? ${imageAdditionalContext}"),
			"My roommate Sam",
		);
		expect(result.result).toBe("fresh result");
		expect(prompt()).toBe("Who is this? My roommate Sam");
		expect(updateCelebrityRecognitionOnImageForContext).not.toHaveBeenCalled();
		expect(insertLlmModelResponseForContext).toHaveBeenCalled();
	});

	it("a context-free celebrity step still uses the shared cache", async () => {
		const result = await run(snapshotFor("celebrity-recognition", "Who is this?"), "My roommate Sam");
		expect(result).toEqual({ result: "Cached celebrity result", llmModelResponseId: null });
		expect(generateObject).not.toHaveBeenCalled();
	});

	it("a context-free celebrity step fills an empty cache", async () => {
		(getImageForContext as any).mockResolvedValue({ ...image, celebrity_recognition: null });
		await run(snapshotFor("celebrity-recognition", "Who is this?"));
		expect(updateCelebrityRecognitionOnImageForContext).toHaveBeenCalledWith(context, imageId, "fresh result");
	});

	it("a context-dependent description step skips the description cache too", async () => {
		(getImageForContext as any).mockResolvedValue({ ...image, image_description: null });
		await run(snapshotFor("image-description", "Describe. ${imageAdditionalContext}"), "x");
		expect(updateImageDescriptionOnImageForContext).not.toHaveBeenCalled();
	});

	it("in local mode, sends image bytes from local storage, never the URL", async () => {
		mockLocal = true;
		await run(snapshotFor("general", "Look"), null);
		const part = (generateObject as any).mock.calls[0][0].messages[0].content[1];
		expect(mockModelImage).toHaveBeenCalledWith(image.url);
		expect(part).toEqual({ type: "image", image: new Uint8Array([1, 2, 3]), mimeType: "image/jpeg" });
	});

	it("text-only steps never load the image", async () => {
		mockLocal = true;
		await run(snapshotFor("general", "Write", "text-only"), null);
		expect(mockModelImage).not.toHaveBeenCalled();
	});
});

describe("local model override", () => {
	const gemini25 = { id: 14, provider_model_id: "gemini-2.5-flash", llm_provider_id: 3 };
	const gemini38 = { id: 20, provider_model_id: "gemini-3.8-flash", llm_provider_id: 3 };
	const googleStep = (slug = "general", prompt = "Describe") => ({
		...snapshotFor(slug, prompt),
		model: gemini25,
		provider: { name: "Google" },
	});
	const withModels = (rows: Record<string, unknown>[]) => {
		const lookups: unknown[][] = [];
		const from = () => {
			const filters: [string, unknown][] = [];
			const builder: Record<string, unknown> = {
				select: () => builder,
				eq: (column: string, value: unknown) => { filters.push([column, value]); return builder; },
				order: () => builder,
				limit: () => builder,
				maybeSingle: async () => {
					lookups.push(filters);
					return { data: rows.find((row) => filters.every(([c, v]) => row[c] === v)) ?? null, error: null };
				},
			};
			return builder;
		};
		return { context: { type: "user", userId: "user-1", supabase: { from } } as any, lookups };
	};
	const runWith = (ctx: any, snapshot: any) =>
		makePipelineStepRequestForContext(ctx, 1, 1, imageId, 2, 3, [], [], { snapshot, additionalContext: null });
	beforeEach(async () => {
		jest.clearAllMocks();
		const overrides = await import("../local/model-overrides");
		overrides.clearModelOverrideCache();
		overrides.clearUnavailableModels();
		mockLocal = true;
		mockOverrides = new Map([["gemini-2.5-flash", "gemini-3.8-flash"]]);
		(getImageForContext as any).mockResolvedValue({ ...image });
		(generateObject as any).mockResolvedValue({ object: { result: "fresh result" } });
	});

	it("runs the replacement model and records its own llm_models id", async () => {
		const { context: ctx } = withModels([gemini38]);
		const google = (await import("@ai-sdk/google")).createGoogleGenerativeAI as jest.Mock;
		await runWith(ctx, googleStep());
		const modelFactory = google.mock.results.at(-1)?.value as jest.Mock;
		expect(modelFactory).toHaveBeenCalledWith("gemini-3.8-flash");
		const recorded = (insertLlmModelResponseForContext as any).mock.calls[0];
		expect(recorded[2]).toBe(20);
	});

	it("leaves other models untouched and records their configured id", async () => {
		const { context: ctx, lookups } = withModels([gemini38]);
		await runWith(ctx, { ...snapshotFor("general", "Write"), model: { id: 1, provider_model_id: "gpt-4.1", llm_provider_id: 1 } });
		expect(lookups).toEqual([]);
		expect((insertLlmModelResponseForContext as any).mock.calls[0][2]).toBe(1);
	});

	it("fails closed, as a permanent error, when the replacement has no model row", async () => {
		const { context: ctx } = withModels([]);
		await expect(runWith(ctx, googleStep())).rejects.toMatchObject({ statusCode: 400, isRetryable: false });
		expect(generateObject).not.toHaveBeenCalled();
	});

	it("never reuses a cached result produced by the configured model", async () => {
		const { context: ctx } = withModels([gemini38]);
		const result = await runWith(ctx, googleStep("celebrity-recognition", "Who is this?"));
		expect(result.result).toBe("fresh result");
		expect(updateCelebrityRecognitionOnImageForContext).not.toHaveBeenCalled();
	});

	it("runs gpt-5.5 for a gpt-5 step through OpenAI, with the step's prompts and schema unchanged", async () => {
		const gpt5 = { id: 16, provider_model_id: "gpt-5-2025-08-07", llm_provider_id: 1 };
		const gpt55 = { id: 20, provider_model_id: "gpt-5.5-2026-04-23", llm_provider_id: 1 };
		mockOverrides = new Map([
			["gemini-2.5-flash", "gemini-3.5-flash"],
			["gpt-5-2025-08-07", "gpt-5.5-2026-04-23"],
		]);
		// The configured model was reported unavailable earlier; the replacement must still run.
		const overrides = await import("../local/model-overrides");
		overrides.rememberUnavailableModel("OpenAI", "gpt-5-2025-08-07");
		const { context: ctx, lookups } = withModels([gpt55, gemini38]);
		const base = snapshotFor("general", "Write captions for ${imageAdditionalContext}", "text-only");
		const step = { ...base, step: { ...base.step, llm_temperature: null }, model: gpt5 };
		await makePipelineStepRequestForContext(ctx, 99, 155, imageId, 2, 3, [], [], {
			snapshot: step,
			additionalContext: "my nudge",
		});
		const openai = (await import("@ai-sdk/openai")).createOpenAI as jest.Mock;
		const google = (await import("@ai-sdk/google")).createGoogleGenerativeAI as jest.Mock;
		expect(openai.mock.results.at(-1)?.value).toHaveBeenCalledWith("gpt-5.5-2026-04-23");
		expect(google.mock.results.at(-1)?.value).not.toHaveBeenCalled();
		expect(lookups).toEqual([[["provider_model_id", "gpt-5.5-2026-04-23"], ["llm_provider_id", 1]]]);
		const call = (generateObject as any).mock.calls[0][0];
		expect(call.system).toBe("system");
		// The nudge still reaches the text-only step, labelled as creative direction as before.
		expect(call.prompt).toMatch(/^Write captions for Creative direction[\s\S]*my nudge/);
		expect(call.temperature).toBeNull();
		expect(call.schema).toBeDefined();
		expect((insertLlmModelResponseForContext as any).mock.calls[0][2]).toBe(20);
	});

	it("does not call a model again after the provider reports it not found", async () => {
		mockOverrides = new Map();
		const { context: ctx } = withModels([]);
		(generateObject as any).mockRejectedValueOnce(Object.assign(new Error("models/gemini-2.5-flash is no longer available"),
			{ name: "AI_APICallError", statusCode: 404, isRetryable: false, requestBodyValues: { contents: "PRIVATE PROMPT" } }));
		const logged: unknown[] = [];
		const spy = jest.spyOn(console, "error").mockImplementation((...args) => { logged.push(args); });
		try {
			await expect(runWith(ctx, googleStep())).rejects.toMatchObject({ statusCode: 404 });
			await expect(runWith(ctx, googleStep())).rejects.toMatchObject({ statusCode: 404, isRetryable: false });
		} finally {
			spy.mockRestore();
		}
		expect(generateObject).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(logged)).not.toContain("PRIVATE PROMPT");
	});
});
