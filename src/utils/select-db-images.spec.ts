import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockScoreImagesForHumorPotential = jest.fn<(...args: unknown[]) => Promise<unknown>>();

jest.mock("./score-images-for-humor-potential", () => ({
	scoreImagesForHumorPotential: (...args: unknown[]) => mockScoreImagesForHumorPotential(...args),
}));

function makeContext(result: {
	data: Array<{ id: string; url: string }> | null;
	error: unknown;
}) {
	const rpc = jest.fn(async () => result);

	return {
		context: {
			type: "machine",
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write"],
			supabase: { rpc },
		},
		rpc,
	};
}

describe("selectDbImagesForContext", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockScoreImagesForHumorPotential.mockResolvedValue({ scoredImages: [], errors: [] });
	});

	it("selects 25 random DB images and maps them to the step-1 response shape", async () => {
		const { selectDbImagesForContext } = await import("./select-db-images");
		const { context, rpc } = makeContext({
			data: [
				{ id: "image-1", url: "https://images.example.com/image-1.jpeg" },
				{ id: "image-2", url: "https://images.example.com/image-2.png" },
				{ id: "image-3", url: "https://images.example.com/image-3.gif" },
				{ id: "image-4", url: "https://images.example.com/image-4.webp" },
			],
			error: null,
		});

		await expect(selectDbImagesForContext(context as never)).resolves.toEqual({
			uploadedImages: [
				{
					imageId: "image-1",
					imageUrl: "https://images.example.com/image-1.jpeg",
				},
				{
					imageId: "image-2",
					imageUrl: "https://images.example.com/image-2.png",
				},
				{
					imageId: "image-3",
					imageUrl: "https://images.example.com/image-3.gif",
				},
				{
					imageId: "image-4",
					imageUrl: "https://images.example.com/image-4.webp",
				},
			],
			errors: [],
		});

		expect(rpc).toHaveBeenCalledWith("select_random_images", {
			limit_count: 100,
		});
		expect(mockScoreImagesForHumorPotential).toHaveBeenCalledWith(
			[
				{ imageId: "image-1", imageUrl: "https://images.example.com/image-1.jpeg" },
				{ imageId: "image-2", imageUrl: "https://images.example.com/image-2.png" },
				{ imageId: "image-3", imageUrl: "https://images.example.com/image-3.gif" },
				{ imageId: "image-4", imageUrl: "https://images.example.com/image-4.webp" },
			],
			context,
		);
	});

	it("filters out DB image URLs with unsupported LLM image extensions", async () => {
		const { selectDbImagesForContext } = await import("./select-db-images");
		const { context } = makeContext({
			data: [
				{ id: "image-jpg", url: "https://images.example.com/image-jpg.jpg" },
				{ id: "image-heic", url: "https://images.example.com/image-heic.heic" },
				{ id: "image-no-ext", url: "https://images.example.com/image-no-ext" },
				{ id: "image-query", url: "https://images.example.com/image-query.webp?width=640" },
			],
			error: null,
		});

		await expect(selectDbImagesForContext(context as never)).resolves.toEqual({
			uploadedImages: [
				{
					imageId: "image-query",
					imageUrl: "https://images.example.com/image-query.webp?width=640",
				},
			],
			errors: [],
		});
	});

	it("limits selected DB images when a selected image limit is provided", async () => {
		const { selectDbImagesForContext } = await import("./select-db-images");
		const { context } = makeContext({
			data: [
				{ id: "image-1", url: "https://images.example.com/image-1.jpeg" },
				{ id: "image-2", url: "https://images.example.com/image-2.png" },
			],
			error: null,
		});

		await expect(
			selectDbImagesForContext(context as never, { selectedImageLimit: 1 }),
		).resolves.toEqual({
			uploadedImages: [
				{
					imageId: "image-1",
					imageUrl: "https://images.example.com/image-1.jpeg",
				},
			],
			errors: [],
		});
	});

	it("throws RPC errors", async () => {
		const { selectDbImagesForContext } = await import("./select-db-images");
		const error = { message: "rpc failed" };
		const { context } = makeContext({
			data: null,
			error,
		});

		await expect(selectDbImagesForContext(context as never)).rejects.toBe(error);
	});

	it("merges humor potential scores into matching images and appends scoring errors", async () => {
		mockScoreImagesForHumorPotential.mockResolvedValue({
			scoredImages: [
				{
					imageId: "image-1",
					imageUrl: "https://images.example.com/image-1.jpeg",
					score: 0.82,
					reasoning: "Clear emotional charge.",
					primarySignal: "theatrical",
				},
			],
			errors: [{ imageId: "image-2", message: "Empty humor potential score response" }],
		});

		const { selectDbImagesForContext } = await import("./select-db-images");
		const { context } = makeContext({
			data: [
				{ id: "image-1", url: "https://images.example.com/image-1.jpeg" },
				{ id: "image-2", url: "https://images.example.com/image-2.png" },
			],
			error: null,
		});

		await expect(selectDbImagesForContext(context as never)).resolves.toEqual({
			uploadedImages: [
				{
					imageId: "image-1",
					imageUrl: "https://images.example.com/image-1.jpeg",
					score: 0.82,
					reasoning: "Clear emotional charge.",
					primarySignal: "theatrical",
				},
				{
					imageId: "image-2",
					imageUrl: "https://images.example.com/image-2.png",
				},
			],
			errors: [{ imageId: "image-2", message: "Empty humor potential score response" }],
		});
	});
});
