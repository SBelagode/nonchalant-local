import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockReadBody = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAuthenticateRequest = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRequireScope = jest.fn<(...args: unknown[]) => void>();
const mockCreateRequestDbContext = jest.fn<(...args: unknown[]) => unknown>();
const mockUploadImageFromUrlForContext =
	jest.fn<(...args: unknown[]) => Promise<{ imageId: string }>>();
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

jest.mock("~/utils/upload-image-from-url", () => ({
	uploadImageFromUrlForContext: (...args: unknown[]) => mockUploadImageFromUrlForContext(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

async function loadHandler() {
	const { default: handler } = await import("./ingest-images.post");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("ingest-images route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockReadBody.mockResolvedValue({
			images: [
				{
					imageUrl: "https://example.com/one.jpg",
					sourceUrl: "https://example.com/post/1",
					sourceType: "reddit",
					externalId: "post-1",
					metadata: { subreddit: "columbia" },
				},
				{
					imageUrl: "https://example.com/two.jpg",
				},
			],
			isCommonUse: true,
		});
		const principal = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write"],
		};
		mockAuthenticateRequest.mockResolvedValue(principal);
		mockCreateRequestDbContext.mockReturnValue({ ...principal, supabase: { from: jest.fn() } });
		mockUploadImageFromUrlForContext
			.mockResolvedValueOnce({ imageId: "image-1" })
			.mockResolvedValueOnce({ imageId: "image-2" });
	});

	it("uploads multiple source-agnostic image URLs", async () => {
		const handler = await loadHandler();
		const event = {};

		await expect(handler(event)).resolves.toEqual({
			uploadedImages: [
				{
					imageUrl: "https://example.com/one.jpg",
					imageId: "image-1",
					sourceUrl: "https://example.com/post/1",
					sourceType: "reddit",
					externalId: "post-1",
					metadata: { subreddit: "columbia" },
				},
				{
					imageUrl: "https://example.com/two.jpg",
					imageId: "image-2",
					sourceUrl: undefined,
					sourceType: undefined,
					externalId: undefined,
					metadata: undefined,
				},
			],
			errors: [],
		});

		expect(mockAuthenticateRequest).toHaveBeenCalledWith(event);
		expect(mockRequireScope).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			"images:write",
		);
		expect(mockUploadImageFromUrlForContext).toHaveBeenCalledTimes(2);
		expect(mockUploadImageFromUrlForContext).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			{
				imageUrl: "https://example.com/one.jpg",
				isCommonUse: true,
			},
		);
	});

	it("returns per-image upload errors without failing the whole batch", async () => {
		mockUploadImageFromUrlForContext.mockReset();
		mockUploadImageFromUrlForContext
			.mockRejectedValueOnce(new Error("download failed"))
			.mockResolvedValueOnce({ imageId: "image-2" });

		const handler = await loadHandler();

		await expect(handler({})).resolves.toEqual({
			uploadedImages: [
				{
					imageUrl: "https://example.com/two.jpg",
					imageId: "image-2",
					sourceUrl: undefined,
					sourceType: undefined,
					externalId: undefined,
					metadata: undefined,
				},
			],
			errors: [
				{
					imageUrl: "https://example.com/one.jpg",
					stage: "upload",
					message: "download failed",
				},
			],
		});
	});

	it("rejects empty image arrays before uploading", async () => {
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockReadBody.mockResolvedValue({ images: [] });

		const handler = await loadHandler();

		await expect(handler({})).rejects.toMatchObject({
			statusCode: 400,
			message: "images must be a non-empty array",
		});
		expect(mockUploadImageFromUrlForContext).not.toHaveBeenCalled();

		consoleError.mockRestore();
	});
});
