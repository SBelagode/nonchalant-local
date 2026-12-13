// Tests embedText keyword weighting/embedding; run with `npm test -- src/utils/embeddings.spec.ts`
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockEmbeddingFn = jest.fn();
const mockEmbed = jest.fn();
const mockGenerateText = jest.fn();

jest.mock("@ai-sdk/openai", () => {
	const mockOpenAi = Object.assign((model: string) => `model-${model}`, {
		embedding: (model: string) => mockEmbeddingFn(model),
	});

	return {
		createOpenAI: jest.fn(() => mockOpenAi),
	};
});

jest.mock("ai", () => ({
	embed: (args: unknown) => mockEmbed(args),
	generateText: (args: unknown) => mockGenerateText(args),
}));

import { embedText } from "./embeddings";

describe("embedText", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.OPENAI_API_KEY = "test-openai-key";
		mockEmbeddingFn.mockReturnValue("embedding-model");
		mockEmbed.mockResolvedValue({ embedding: [0.1, 0.2, 0.3] });
	});

	it("throws when OPENAI_API_KEY is missing", async () => {
		delete process.env.OPENAI_API_KEY;

		await expect(embedText("some prompt")).rejects.toThrow("OPENAI_API_KEY is not set");
	});

	it("returns embedding array using weighted generated keywords", async () => {
		mockGenerateText.mockResolvedValue({ text: "cat, dog" });

		const result = await embedText("A cat chasing another cat in a garden with a dog watching");

		expect(mockEmbeddingFn).toHaveBeenCalledWith("text-embedding-3-small");
		expect(mockGenerateText).toHaveBeenCalled();
		expect(mockEmbed).toHaveBeenCalledWith({
			model: "embedding-model",
			value: "cat, cat, dog",
		});
		expect(result).toEqual([0.1, 0.2, 0.3]);
	});

	it("caps repeated keyword weighting to three instances", async () => {
		mockGenerateText.mockResolvedValue({ text: "cat" });

		await embedText("cat cat cat cat cat");

		expect(mockEmbed).toHaveBeenCalledWith({
			model: "embedding-model",
			value: "cat, cat, cat",
		});
	});

	it("falls back to heuristic keywords when generation fails", async () => {
		const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
		mockGenerateText.mockRejectedValue(new Error("provider down"));

		await embedText("Make a silly roast about 'campus squirrel' at Hamilton stairwell");

		expect(warnSpy).toHaveBeenCalled();
		expect(mockEmbed).toHaveBeenCalledWith({
			model: "embedding-model",
			value: "campus squirrel, Make, Hamilton, stairwell",
		});

		warnSpy.mockRestore();
	});

	it("uses original prompt when parsed keyword list is empty", async () => {
		mockGenerateText.mockResolvedValue({ text: "funny, tone, vibe" });

		await embedText("Original prompt text");

		expect(mockEmbed).toHaveBeenCalledWith({
			model: "embedding-model",
			value: "Original prompt text",
		});
	});

	it("falls back to heuristic extraction when model returns only whitespace", async () => {
		mockGenerateText.mockResolvedValue({ text: "   " });

		await embedText("A playful campus squirrel");

		expect(mockEmbed).toHaveBeenCalledWith({
			model: "embedding-model",
			value: "playful, campus, squirrel",
		});
	});

	it("skips empty keyword parts from generated output", async () => {
		mockGenerateText.mockResolvedValue({ text: "cat,,dog\n\n" });

		await embedText("A cat with a dog");

		expect(mockEmbed).toHaveBeenCalledWith({
			model: "embedding-model",
			value: "cat, dog",
		});
	});

	it("falls back to trimmed prompt when heuristic cannot extract keywords", async () => {
		const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
		mockGenerateText.mockRejectedValue(new Error("provider down"));

		await embedText("???");

		expect(mockEmbed).toHaveBeenCalledWith({
			model: "embedding-model",
			value: "???",
		});

		warnSpy.mockRestore();
	});

	it("returns empty input when prompt is empty", async () => {
		mockGenerateText.mockResolvedValue({ text: "" });

		await embedText("");

		expect(mockEmbed).toHaveBeenCalledWith({
			model: "embedding-model",
			value: "",
		});
	});
});
