import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { DedupeCaptionInput } from "~/types/dedupe";

const mockOpenAiResponses = jest.fn(() => "mocked-openai-response-model");
const mockCreateOpenAI = jest.fn(() => ({ responses: mockOpenAiResponses }));
const mockGenerateObject = jest.fn();
const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);
const mockRequireScope = jest.fn();

jest.mock("@ai-sdk/openai", () => ({
	__esModule: true,
	createOpenAI: (...args: unknown[]) => mockCreateOpenAI(...args),
}));

jest.mock("ai", () => ({
	__esModule: true,
	generateObject: (...args: unknown[]) => mockGenerateObject(...args),
}));

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
}));

jest.mock("~/utils/authenticate-request", () => ({
	requireScope: (...args: unknown[]) => mockRequireScope(...args),
}));

import {
	DEDUPE_EMBEDDING_MODEL,
	EMBEDDING_BATCH_SIZE,
	MAX_DEDUPE_CAPTIONS,
	buildDedupeResponse,
	createCaptionEmbeddings,
	createEmbeddings,
	getDedupeCaptionsForStudy,
	nameDedupeBuckets,
	normalizeDedupeBody,
	normalizeNameDedupeBucketsBody,
	requireCaptionDedupeAccess,
} from "./caption-dedupe";

const originalFetch = globalThis.fetch;

function caption(overrides: Partial<DedupeCaptionInput>): DedupeCaptionInput {
	return {
		mappingId: 1,
		captionId: "caption-1",
		caption: "caption",
		imageId: "image-1",
		imageUrl: "https://images.example.com/image-1.jpg",
		likeCount: 0,
		...overrides,
	};
}

function makeContext(data: unknown, error: unknown = null) {
	const range = jest.fn<() => Promise<{ data: unknown; error: unknown }>>();
	const order = jest.fn(() => ({ range }));
	const eq = jest.fn(() => ({ order }));
	const select = jest.fn(() => ({ eq }));
	const from = jest.fn(() => ({ select }));
	range.mockResolvedValue({ data, error });

	return {
		context: {
			type: "machine",
			authClientRowId: 1,
			clientId: "client-1",
			token: "token",
			scopes: ["captions:write"],
			supabase: { from },
		},
		from,
		select,
		eq,
		order,
		range,
	};
}

describe("caption dedupe helpers", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.OPENAI_API_KEY = "test-openai-key";
		process.env.DEDUPE_BUCKET_NAME_MODEL = "";
		globalThis.fetch = originalFetch;
		mockGenerateObject.mockResolvedValue({
			object: {
				names: [{ id: "bucket-1", name: "Library Panic" }],
			},
		});
	});

	it("builds cosine groups, keeps unrelated captions in other, and sorts bucket entries", () => {
		const result = buildDedupeResponse({
			studyId: 44,
			embeddingModel: DEDUPE_EMBEDDING_MODEL,
			captions: [
				caption({ mappingId: 20, captionId: "caption-20", caption: "same joke" }),
				caption({ mappingId: 10, captionId: "caption-10", caption: "same joke again" }),
				caption({ mappingId: 30, captionId: "caption-30", caption: "different joke" }),
			],
			embeddings: [
				[1, 0],
				[1, 0],
				[0, 1],
			],
		});

		expect(result).toMatchObject({
			studyId: 44,
			embeddingModel: DEDUPE_EMBEDDING_MODEL,
			embeddingDimensions: 2,
			cosine: {
				method: "cosine",
				metadata: {
					threshold: 0.4,
					minGroupSize: 2,
					comparedPairCount: 3,
					matchedPairCount: 1,
				},
			},
		});
		expect(result.cosine.buckets).toHaveLength(1);
		expect(result.cosine.buckets[0].mappingIds).toEqual([10, 20]);
		expect(result.cosine.other.map((entry) => entry.mappingId)).toEqual([30]);
		expect(result.hdbscan.metadata).toMatchObject({
			minClusterSize: 2,
			minSamples: 1,
			metric: "precomputed-cosine-distance",
			clusterSelectionMethod: "eom",
		});
	});

	it("does not put transitive cosine matches in one bucket when every pair is not related", () => {
		const result = buildDedupeResponse({
			studyId: 44,
			embeddingModel: DEDUPE_EMBEDDING_MODEL,
			captions: [
				caption({ mappingId: 1, captionId: "caption-1" }),
				caption({ mappingId: 2, captionId: "caption-2" }),
				caption({ mappingId: 3, captionId: "caption-3" }),
			],
			embeddings: [
				[1, 0],
				[0.5, Math.sqrt(0.75)],
				[-0.2, Math.sqrt(0.96)],
			],
		});

		expect(result.cosine.metadata).toMatchObject({
			threshold: 0.4,
			matchedPairCount: 2,
		});
		expect(result.cosine.buckets).toHaveLength(1);
		expect(result.cosine.buckets[0].mappingIds).toHaveLength(2);
		expect(result.cosine.buckets[0].mappingIds).not.toContain(1);
		expect(result.cosine.other.map((entry) => entry.mappingId)).toEqual([1]);
	});

	it("adds captions to cosine buckets only when they match every existing bucket caption", () => {
		const result = buildDedupeResponse({
			studyId: 44,
			embeddingModel: DEDUPE_EMBEDDING_MODEL,
			captions: [
				caption({ mappingId: 1, captionId: "caption-1" }),
				caption({ mappingId: 2, captionId: "caption-2" }),
				caption({ mappingId: 3, captionId: "caption-3" }),
				caption({ mappingId: 4, captionId: "caption-4" }),
			],
			embeddings: [
				[1, 0],
				[0.9, Math.sqrt(0.19)],
				[0.8, Math.sqrt(0.36)],
				[-1, 0],
			],
		});

		expect(result.cosine.buckets).toHaveLength(1);
		expect(result.cosine.buckets[0].mappingIds).toEqual([1, 2, 3]);
		expect(result.cosine.other.map((entry) => entry.mappingId)).toEqual([4]);
	});

	it("handles empty and mismatched embeddings without grouping invalid vectors", () => {
		const result = buildDedupeResponse({
			studyId: 1,
			embeddingModel: DEDUPE_EMBEDDING_MODEL,
			captions: [
				caption({ mappingId: 1, caption: "" }),
				caption({ mappingId: 2, caption: "valid" }),
			],
			embeddings: [[], [1, 0]],
		});

		expect(result.embeddingDimensions).toBe(2);
		expect(result.cosine.buckets).toEqual([]);
		expect(result.cosine.other.map((entry) => entry.mappingId)).toEqual([1, 2]);
	});

	it("returns all captions as HDBSCAN other when fewer than the minimum cluster size", () => {
		const result = buildDedupeResponse({
			studyId: 1,
			embeddingModel: DEDUPE_EMBEDDING_MODEL,
			captions: [caption({ mappingId: 1 })],
			embeddings: [[1, 0]],
		});

		expect(result.hdbscan).toMatchObject({
			method: "hdbscan",
			buckets: [],
			metadata: { cutWeight: 0 },
		});
		expect(result.hdbscan.other.map((entry) => entry.mappingId)).toEqual([1]);
	});

	it("normalizes valid and invalid request bodies", () => {
		expect(normalizeDedupeBody({ studyId: "12" })).toEqual({ studyId: 12 });
		expect(() => normalizeDedupeBody([])).toThrow("Request body must be an object");
		expect(() => normalizeDedupeBody({ studyId: 0 })).toThrow("studyId is required");
	});

	it("normalizes bucket naming request bodies", () => {
		expect(
			normalizeNameDedupeBucketsBody({
				buckets: [
					{
						id: " bucket-1 ",
						captions: [{ caption: " First caption " }, "Second caption", { caption: " " }],
					},
				],
			}),
		).toEqual(
			{
				buckets: [
					{
						id: "bucket-1",
						captions: [{ caption: "First caption" }, { caption: "Second caption" }],
					},
				],
			}.buckets,
		);

		expect(() => normalizeNameDedupeBucketsBody({ buckets: [] })).toThrow(
			"At least one bucket is required",
		);
		expect(() =>
			normalizeNameDedupeBucketsBody({
				buckets: [{ id: "bucket-1", captions: [{ caption: " " }] }],
			}),
		).toThrow("Bucket bucket-1 requires at least one non-empty caption");
	});

	it("requires captions:write for machine principals and superadmin profiles for users", async () => {
		const machinePrincipal = {
			type: "machine" as const,
			authClientRowId: 1,
			clientId: "client-1",
			token: "token",
			scopes: ["captions:write"],
		};
		await expect(
			requireCaptionDedupeAccess(machinePrincipal, { ...machinePrincipal, supabase: {} } as never),
		).resolves.toBeUndefined();
		expect(mockRequireScope).toHaveBeenCalledWith(machinePrincipal, "captions:write");

		const single = jest.fn<() => Promise<{ data: { is_superadmin: boolean }; error: null }>>();
		const eq = jest.fn(() => ({ single }));
		const select = jest.fn(() => ({ eq }));
		const from = jest.fn(() => ({ select }));
		single.mockResolvedValue({ data: { is_superadmin: true }, error: null });
		const userPrincipal = { type: "user" as const, userId: "user-1", token: "token" };

		await expect(
			requireCaptionDedupeAccess(userPrincipal, {
				...userPrincipal,
				supabase: { from },
			} as never),
		).resolves.toBeUndefined();
		expect(from).toHaveBeenCalledWith("profiles");
	});

	it("rejects non-superadmin users and profile lookup failures", async () => {
		const single =
			jest.fn<() => Promise<{ data: { is_superadmin: boolean } | null; error: unknown }>>();
		const eq = jest.fn(() => ({ single }));
		const select = jest.fn(() => ({ eq }));
		const from = jest.fn(() => ({ select }));
		const userPrincipal = { type: "user" as const, userId: "user-1", token: "token" };

		single.mockResolvedValueOnce({ data: { is_superadmin: false }, error: null });
		await expect(
			requireCaptionDedupeAccess(userPrincipal, {
				...userPrincipal,
				supabase: { from },
			} as never),
		).rejects.toMatchObject({ statusCode: 403 });

		single.mockResolvedValueOnce({ data: null, error: { message: "query failed" } });
		await expect(
			requireCaptionDedupeAccess(userPrincipal, {
				...userPrincipal,
				supabase: { from },
			} as never),
		).rejects.toMatchObject({ statusCode: 500, message: "Failed to verify permissions" });
	});

	it("fetches and maps study caption rows from Supabase", async () => {
		const rows = [
			{
				id: 8,
				caption_id: "caption-8",
				captions: {
					id: "caption-8",
					content: "  Trimmed caption  ",
					image_id: "image-8",
					like_count: 3,
					images: { url: "https://images.example.com/image-8.jpg" },
				},
			},
		];
		const { context, from, eq, order, range } = makeContext(rows);

		await expect(getDedupeCaptionsForStudy(context as never, 44)).resolves.toEqual([
			{
				mappingId: 8,
				captionId: "caption-8",
				caption: "Trimmed caption",
				imageId: "image-8",
				imageUrl: "https://images.example.com/image-8.jpg",
				likeCount: 3,
			},
		]);
		expect(from).toHaveBeenCalledWith("study_caption_mappings");
		expect(eq).toHaveBeenCalledWith("study_id", 44);
		expect(order).toHaveBeenCalledWith("created_datetime_utc", { ascending: false });
		expect(range).toHaveBeenCalledWith(0, MAX_DEDUPE_CAPTIONS);
	});

	it("rejects empty, oversized, and failed Supabase caption fetches", async () => {
		await expect(
			getDedupeCaptionsForStudy(makeContext([]).context as never, 44),
		).rejects.toMatchObject({
			statusCode: 400,
			message: "At least one caption is required",
		});

		const tooManyRows = Array.from({ length: MAX_DEDUPE_CAPTIONS + 1 }, (_, index) => ({
			id: index + 1,
			caption_id: `caption-${index + 1}`,
			captions: null,
		}));
		await expect(
			getDedupeCaptionsForStudy(makeContext(tooManyRows).context as never, 44),
		).rejects.toMatchObject({
			statusCode: 400,
			message: `Dedupe supports up to ${MAX_DEDUPE_CAPTIONS} captions at a time`,
		});

		await expect(
			getDedupeCaptionsForStudy(
				makeContext(null, { message: "query failed" }).context as never,
				44,
			),
		).rejects.toMatchObject({
			statusCode: 500,
			message: "Failed to fetch study captions",
		});
	});

	it("embeds only non-empty captions and restores embeddings to original order", async () => {
		const fetchMock = jest.fn<typeof fetch>();
		globalThis.fetch = fetchMock;
		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => ({
				data: [{ index: 0, embedding: [0.1, 0.2] }],
			}),
		} as Response);

		await expect(
			createCaptionEmbeddings([
				caption({ mappingId: 1, caption: "  " }),
				caption({ mappingId: 2, caption: "A caption" }),
			]),
		).resolves.toEqual([[], [0.1, 0.2]]);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const requestBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
		expect(requestBody).toEqual({
			input: ["A caption"],
			model: DEDUPE_EMBEDDING_MODEL,
			encoding_format: "float",
		});
	});

	it("batches embeddings and sorts OpenAI results by index", async () => {
		const fetchMock = jest.fn<typeof fetch>();
		globalThis.fetch = fetchMock;
		fetchMock
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					data: Array.from({ length: EMBEDDING_BATCH_SIZE }, (_, index) => ({
						index,
						embedding: [index],
					})).reverse(),
				}),
			} as Response)
			.mockResolvedValueOnce({
				ok: true,
				json: async () => ({
					data: [{ index: 0, embedding: [EMBEDDING_BATCH_SIZE] }],
				}),
			} as Response);

		const result = await createEmbeddings(
			Array.from({ length: EMBEDDING_BATCH_SIZE + 1 }, (_, index) => `caption ${index}`),
		);

		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(result[0]).toEqual([0]);
		expect(result[EMBEDDING_BATCH_SIZE]).toEqual([EMBEDDING_BATCH_SIZE]);
	});

	it("returns no embeddings for empty input and rejects OpenAI failures", async () => {
		await expect(createEmbeddings([])).resolves.toEqual([]);

		process.env.OPENAI_API_KEY = "";
		await expect(createEmbeddings(["caption"])).rejects.toMatchObject({
			statusCode: 500,
			message: "Missing OPENAI_API_KEY",
		});

		process.env.OPENAI_API_KEY = "test-openai-key";
		const fetchMock = jest.fn<typeof fetch>();
		globalThis.fetch = fetchMock;
		fetchMock.mockResolvedValue({
			ok: false,
			status: 429,
			json: async () => ({ error: { message: "rate limited" } }),
		} as Response);
		await expect(createEmbeddings(["caption"])).rejects.toMatchObject({
			statusCode: 502,
			message: "rate limited",
		});

		fetchMock.mockResolvedValue({
			ok: true,
			json: async () => ({ data: [] }),
		} as Response);
		await expect(createEmbeddings(["caption"])).rejects.toMatchObject({
			statusCode: 502,
			message: "Embedding count mismatch. Expected 1, received 0.",
		});
	});

	it("generates and sanitizes dedupe bucket names", async () => {
		process.env.DEDUPE_BUCKET_NAME_MODEL = "test-name-model";
		mockGenerateObject.mockResolvedValue({
			object: {
				names: [
					{ id: "bucket-1", name: '"Library Panic!"' },
					{ id: "bucket-2", name: "this name has too many words" },
				],
			},
		});

		await expect(
			nameDedupeBuckets([
				{ id: "bucket-1", captions: [{ caption: "caption one" }] },
				{ id: "bucket-2", captions: [{ caption: "caption two" }] },
				{ id: "bucket-3", captions: [{ caption: "caption three" }] },
			]),
		).resolves.toEqual({
			names: [
				{ id: "bucket-1", name: "Library Panic" },
				{ id: "bucket-2", name: "Similar Captions" },
				{ id: "bucket-3", name: "Similar Captions" },
			],
		});

		expect(mockCreateOpenAI).toHaveBeenCalledWith({ apiKey: "test-openai-key" });
		expect(mockOpenAiResponses).toHaveBeenCalledWith("test-name-model");
		expect(mockGenerateObject).toHaveBeenCalledWith(
			expect.objectContaining({
				model: "mocked-openai-response-model",
				temperature: 0.2,
			}),
		);
	});

	it("rejects bucket naming when OpenAI is not configured", async () => {
		process.env.OPENAI_API_KEY = "";

		await expect(
			nameDedupeBuckets([{ id: "bucket-1", captions: [{ caption: "caption" }] }]),
		).rejects.toMatchObject({
			statusCode: 500,
			message: "Missing OPENAI_API_KEY",
		});
	});
});
