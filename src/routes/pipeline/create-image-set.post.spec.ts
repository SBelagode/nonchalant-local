import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockReadBody = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAuthenticateRequest = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRequireScope = jest.fn<(...args: unknown[]) => void>();
const mockCreateRequestDbContext = jest.fn<(...args: unknown[]) => unknown>();
const mockNormalizeCreateImageSetBody = jest.fn<(...args: unknown[]) => unknown>();
const mockCreateImageSetForContext = jest.fn<(...args: unknown[]) => Promise<unknown>>();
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

jest.mock("~/utils/caption-image-set", () => ({
	normalizeCreateImageSetBody: (...args: unknown[]) => mockNormalizeCreateImageSetBody(...args),
	createImageSetForContext: (...args: unknown[]) => mockCreateImageSetForContext(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

async function loadHandler() {
	const { default: handler } = await import("./create-image-set.post");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("create-image-set route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockReadBody.mockResolvedValue({
			imageIds: ["image-1", "image-2"],
			slug: "custom-image-set",
		});
		mockNormalizeCreateImageSetBody.mockReturnValue({
			imageIds: ["image-1", "image-2"],
			slug: "custom-image-set",
		});
		const principal = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
		};
		mockAuthenticateRequest.mockResolvedValue(principal);
		mockCreateRequestDbContext.mockReturnValue({ ...principal, supabase: { from: jest.fn() } });
		mockCreateImageSetForContext.mockResolvedValue({
			studyImageSetId: 11,
			imageSetSlug: "custom-image-set",
			imageIds: ["image-1", "image-2"],
		});
	});

	it("authenticates, requires captions scope, and creates an image set", async () => {
		const handler = await loadHandler();
		const event = {};

		await expect(handler(event)).resolves.toEqual({
			studyImageSetId: 11,
			imageSetSlug: "custom-image-set",
			imageIds: ["image-1", "image-2"],
		});

		expect(mockAuthenticateRequest).toHaveBeenCalledWith(event);
		expect(mockRequireScope).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			"captions:write",
		);
		expect(mockNormalizeCreateImageSetBody).toHaveBeenCalledWith({
			imageIds: ["image-1", "image-2"],
			slug: "custom-image-set",
		});
		expect(mockCreateImageSetForContext).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			{
				imageIds: ["image-1", "image-2"],
				slug: "custom-image-set",
			},
		);
	});
});
