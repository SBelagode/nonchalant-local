import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockReadBody = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAuthenticateRequest = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockCreateRequestDbContext = jest.fn<(...args: unknown[]) => unknown>();
const mockNormalizeDedupeBody = jest.fn<(...args: unknown[]) => { studyId: number }>();
const mockRequireCaptionDedupeAccess = jest.fn<(...args: unknown[]) => Promise<void>>();
const mockDedupeCaptionsForStudy = jest.fn<(...args: unknown[]) => Promise<unknown>>();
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
	normalizeDedupeBody: (...args: unknown[]) => mockNormalizeDedupeBody(...args),
	requireCaptionDedupeAccess: (...args: unknown[]) => mockRequireCaptionDedupeAccess(...args),
	dedupeCaptionsForStudy: (...args: unknown[]) => mockDedupeCaptionsForStudy(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

async function loadHandler() {
	const { default: handler } = await import("./deduplicate-study-captions.post");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("POST /pipeline/deduplicate-study-captions", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockReadBody.mockResolvedValue({ studyId: 44 });
		mockNormalizeDedupeBody.mockReturnValue({ studyId: 44 });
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
		mockDedupeCaptionsForStudy.mockResolvedValue({
			studyId: 44,
			embeddingModel: "text-embedding-3-large",
			embeddingDimensions: 2,
			generatedAt: "2026-07-22T00:00:00.000Z",
			cosine: { method: "cosine", buckets: [], other: [], metadata: {} },
			hdbscan: { method: "hdbscan", buckets: [], other: [], metadata: {} },
		});
	});

	it("authenticates, authorizes, normalizes the body, and returns dedupe results", async () => {
		const handler = await loadHandler();
		const event = {};

		await expect(handler(event)).resolves.toMatchObject({
			studyId: 44,
			embeddingModel: "text-embedding-3-large",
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
		expect(mockNormalizeDedupeBody).toHaveBeenCalledWith({ studyId: 44 });
		expect(mockDedupeCaptionsForStudy).toHaveBeenCalledWith(expect.objectContaining(principal), 44);
	});

	it("wraps helper errors with their status and message", async () => {
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockNormalizeDedupeBody.mockImplementation(() => {
			throw Object.assign(new Error("studyId is required"), {
				statusCode: 400,
				statusMessage: "Bad Request",
			});
		});

		const handler = await loadHandler();

		await expect(handler({})).rejects.toMatchObject({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "studyId is required",
		});
		expect(mockDedupeCaptionsForStudy).not.toHaveBeenCalled();

		consoleError.mockRestore();
	});
});
