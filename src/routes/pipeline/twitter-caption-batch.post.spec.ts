import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockReadBody = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAuthenticateRequest = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRequireScope = jest.fn<(...args: unknown[]) => void>();
const mockCreateRequestDbContext = jest.fn<(...args: unknown[]) => unknown>();
const mockIngestImagesForContext = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCreateCaptionImageSetForContext = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockNormalizeCaptionTopics = jest.fn<(...args: unknown[]) => string[]>();
const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
}));

jest.mock("~/utils/authenticate-request", () => ({
	authenticateRequest: (...args: unknown[]) => mockAuthenticateRequest(...args),
	requireScope: (...args: unknown[]) => mockRequireScope(...args),
}));

jest.mock("~/utils/request-db-context", () => ({
	createRequestDbContext: (...args: unknown[]) => mockCreateRequestDbContext(...args),
}));

jest.mock("~/utils/generate-captions", () => ({
	normalizeCaptionTopics: (...args: unknown[]) => mockNormalizeCaptionTopics(...args),
}));

jest.mock("~/utils/ingest-images", () => ({
	ingestImagesForContext: (...args: unknown[]) => mockIngestImagesForContext(...args),
	normalizeImageUrl: (value: unknown) => {
		if (typeof value !== "string" || value.trim() === "") {
			throw Object.assign(new Error("Missing or invalid imageUrl in POST body"), {
				statusCode: 400,
			});
		}
		return value.trim();
	},
	normalizeOptionalString: (value: unknown) =>
		typeof value === "string" && value.trim() !== "" ? value.trim() : undefined,
}));

jest.mock("~/utils/caption-image-set", () => ({
	createCaptionImageSetForContext: (...args: unknown[]) =>
		mockCreateCaptionImageSetForContext(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

async function loadHandler() {
	const { default: handler } = await import("./twitter-caption-batch.post");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("twitter-caption-batch route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockNormalizeCaptionTopics.mockImplementation((topics) =>
			Array.isArray(topics) ? topics : [],
		);
		mockReadBody.mockResolvedValue({
			images: [
				{
					imageUrl: "https://pbs.twimg.com/media/image-one.jpg",
					sourceUrl: "https://x.com/user/status/1",
					tweetId: "1",
					mediaKey: "media-1",
				},
				{
					imageUrl: "https://pbs.twimg.com/media/image-two.jpg",
					sourceUrl: "https://x.com/user/status/2",
					tweetId: "2",
				},
			],
			isCommonUse: false,
			topics: ["campus"],
		});
		const principal = {
			type: "machine",
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write", "captions:write"],
		};
		mockAuthenticateRequest.mockResolvedValue(principal);
		mockCreateRequestDbContext.mockReturnValue({ ...principal, supabase: { from: jest.fn() } });
		mockIngestImagesForContext.mockResolvedValue({
			uploadedImages: [
				{
					imageUrl: "https://pbs.twimg.com/media/image-one.jpg",
					sourceUrl: "https://x.com/user/status/1",
					imageId: "image-1",
				},
				{
					imageUrl: "https://pbs.twimg.com/media/image-two.jpg",
					sourceUrl: "https://x.com/user/status/2",
					imageId: "image-2",
				},
			],
			errors: [],
		});
		mockCreateCaptionImageSetForContext.mockResolvedValue({
			studyImageSetId: 11,
			imageSetSlug: "2026-06-29-image-set",
			studyId: 22,
			studySlug: "2026-06-29",
			studyStartDatetimeUtc: "2026-06-29T10:00:00Z",
			studyEndDatetimeUtc: "2026-06-30T10:00:00Z",
			humorFlavorId: 7,
			imageIds: ["image-1", "image-2"],
			captionIds: ["caption-1", "caption-2"],
			errors: [],
		});
	});

	it("ingests Twitter images, captions the uploaded image IDs, and preserves response shape", async () => {
		const handler = await loadHandler();
		const event = {};

		await expect(handler(event)).resolves.toEqual({
			studyImageSetId: 11,
			imageSetSlug: "2026-06-29-image-set",
			studyId: 22,
			studySlug: "2026-06-29",
			studyStartDatetimeUtc: "2026-06-29T10:00:00Z",
			studyEndDatetimeUtc: "2026-06-30T10:00:00Z",
			humorFlavorId: 7,
			imageIds: ["image-1", "image-2"],
			uploadedImages: [
				{
					sourceImageUrl: "https://pbs.twimg.com/media/image-one.jpg",
					sourceUrl: "https://x.com/user/status/1",
					imageId: "image-1",
				},
				{
					sourceImageUrl: "https://pbs.twimg.com/media/image-two.jpg",
					sourceUrl: "https://x.com/user/status/2",
					imageId: "image-2",
				},
			],
			captionIds: ["caption-1", "caption-2"],
			errors: [],
		});

		const principal = {
			type: "machine",
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write", "captions:write"],
		};
		expect(mockAuthenticateRequest).toHaveBeenCalledWith(event);
		expect(mockRequireScope).toHaveBeenCalledWith(principal, "images:write");
		expect(mockRequireScope).toHaveBeenCalledWith(principal, "captions:write");
		expect(mockIngestImagesForContext).toHaveBeenCalledWith(expect.objectContaining(principal), {
			images: [
				expect.objectContaining({
					imageUrl: "https://pbs.twimg.com/media/image-one.jpg",
					sourceUrl: "https://x.com/user/status/1",
					sourceType: "twitter",
					externalId: "1",
					metadata: expect.objectContaining({ tweetId: "1", mediaKey: "media-1" }),
				}),
				expect.objectContaining({
					imageUrl: "https://pbs.twimg.com/media/image-two.jpg",
					sourceType: "twitter",
					externalId: "2",
				}),
			],
			isCommonUse: false,
		});
		expect(mockCreateCaptionImageSetForContext).toHaveBeenCalledWith(
			expect.objectContaining(principal),
			{
				imageIds: ["image-1", "image-2"],
				topics: ["campus"],
			},
		);
	});

	it("returns upload and caption errors together", async () => {
		mockIngestImagesForContext.mockResolvedValue({
			uploadedImages: [
				{
					imageUrl: "https://pbs.twimg.com/media/image-two.jpg",
					sourceUrl: "https://x.com/user/status/2",
					imageId: "image-2",
				},
			],
			errors: [
				{
					imageUrl: "https://pbs.twimg.com/media/image-one.jpg",
					stage: "upload",
					message: "download failed",
				},
			],
		});
		mockCreateCaptionImageSetForContext.mockResolvedValue({
			studyImageSetId: 11,
			imageSetSlug: "2026-06-29-image-set",
			studyId: 22,
			studySlug: "2026-06-29",
			studyStartDatetimeUtc: "2026-06-29T10:00:00Z",
			studyEndDatetimeUtc: "2026-06-30T10:00:00Z",
			humorFlavorId: 7,
			imageIds: ["image-2"],
			captionIds: [],
			errors: [
				{
					imageId: "image-2",
					stage: "caption",
					message: "caption failed",
				},
			],
		});

		const handler = await loadHandler();

		await expect(handler({})).resolves.toMatchObject({
			errors: [
				{
					imageUrl: "https://pbs.twimg.com/media/image-one.jpg",
					stage: "upload",
					message: "download failed",
				},
				{
					imageUrl: "https://pbs.twimg.com/media/image-two.jpg",
					stage: "caption",
					message: "caption failed",
				},
			],
		});
	});

	it("rejects an empty image list before running the split pipeline", async () => {
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockReadBody.mockResolvedValue({ images: [] });

		const handler = await loadHandler();

		await expect(handler({})).rejects.toMatchObject({
			statusCode: 400,
			message: "images must be a non-empty array",
		});
		expect(mockIngestImagesForContext).not.toHaveBeenCalled();
		expect(mockCreateCaptionImageSetForContext).not.toHaveBeenCalled();

		consoleError.mockRestore();
	});
});
