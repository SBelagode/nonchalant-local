import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockReadBody = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAuthenticateRequest = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCreateRequestDbContext = jest.fn<(...args: unknown[]) => unknown>();
const mockNormalizeNameDedupeBucketsBody = jest.fn<(...args: unknown[]) => unknown>();
const mockRequireCaptionDedupeAccess = jest.fn<(...args: unknown[]) => Promise<void>>();
const mockNameDedupeBuckets = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
}));

jest.mock("~/utils/authenticate-request", () => ({
	authenticateRequest: (...args: unknown[]) => mockAuthenticateRequest(...args),
}));

jest.mock("~/utils/request-db-context", () => ({
	createRequestDbContext: (...args: unknown[]) => mockCreateRequestDbContext(...args),
}));

jest.mock("~/utils/dedupe/caption-dedupe", () => ({
	normalizeNameDedupeBucketsBody: (...args: unknown[]) =>
		mockNormalizeNameDedupeBucketsBody(...args),
	requireCaptionDedupeAccess: (...args: unknown[]) => mockRequireCaptionDedupeAccess(...args),
	nameDedupeBuckets: (...args: unknown[]) => mockNameDedupeBuckets(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

async function loadHandler() {
	const { default: handler } = await import("./name-dedupe-buckets.post");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("name-dedupe-buckets route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		const buckets = [{ id: "bucket-1", captions: [{ caption: "same joke" }] }];
		mockReadBody.mockResolvedValue({ buckets });
		mockNormalizeNameDedupeBucketsBody.mockReturnValue(buckets);
		const principal = {
			type: "machine",
			authClientRowId: 1,
			clientId: "client-1",
			token: "token",
			scopes: ["captions:write"],
		};
		mockAuthenticateRequest.mockResolvedValue(principal);
		mockCreateRequestDbContext.mockReturnValue({ ...principal, supabase: { from: jest.fn() } });
		mockRequireCaptionDedupeAccess.mockResolvedValue();
		mockNameDedupeBuckets.mockResolvedValue({
			names: [{ id: "bucket-1", name: "Library Panic" }],
		});
	});

	it("authenticates, authorizes, normalizes the body, and returns bucket names", async () => {
		const handler = await loadHandler();
		const event = {};

		await expect(handler(event)).resolves.toEqual({
			names: [{ id: "bucket-1", name: "Library Panic" }],
		});

		const principal = {
			type: "machine",
			authClientRowId: 1,
			clientId: "client-1",
			token: "token",
			scopes: ["captions:write"],
		};
		expect(mockAuthenticateRequest).toHaveBeenCalledWith(event);
		expect(mockCreateRequestDbContext).toHaveBeenCalledWith(principal);
		expect(mockRequireCaptionDedupeAccess).toHaveBeenCalledWith(
			principal,
			expect.objectContaining(principal),
		);
		expect(mockNormalizeNameDedupeBucketsBody).toHaveBeenCalledWith({
			buckets: [{ id: "bucket-1", captions: [{ caption: "same joke" }] }],
		});
		expect(mockNameDedupeBuckets).toHaveBeenCalledWith([
			{ id: "bucket-1", captions: [{ caption: "same joke" }] },
		]);
	});

	it("wraps helper errors with their status and message", async () => {
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockNormalizeNameDedupeBucketsBody.mockImplementation(() => {
			throw Object.assign(new Error("At least one bucket is required"), {
				statusCode: 400,
				statusMessage: "Bad Request",
			});
		});

		const handler = await loadHandler();

		await expect(handler({})).rejects.toMatchObject({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "At least one bucket is required",
		});
		expect(mockNameDedupeBuckets).not.toHaveBeenCalled();

		consoleError.mockRestore();
	});
});
