import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockReadBody = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAuthenticateRequest = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRequireScope = jest.fn<(...args: unknown[]) => void>();
const mockCreateRequestDbContext = jest.fn<(...args: unknown[]) => unknown>();
const mockSelectDbImagesForContext = jest.fn<(...args: unknown[]) => Promise<unknown>>();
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

jest.mock("~/utils/select-db-images", () => ({
	selectDbImagesForContext: (...args: unknown[]) => mockSelectDbImagesForContext(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

async function loadHandler() {
	const { default: handler } = await import("./select-db-images.post");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("select-db-images route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockReadBody.mockResolvedValue({});
		const principal = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write"],
		};
		mockAuthenticateRequest.mockResolvedValue(principal);
		mockCreateRequestDbContext.mockReturnValue({ ...principal, supabase: { rpc: jest.fn() } });
		mockSelectDbImagesForContext.mockResolvedValue({
			uploadedImages: [
				{
					imageId: "image-1",
					imageUrl: "https://images.example.com/image-1.jpg",
				},
			],
			errors: [],
		});
	});

	it("authenticates, requires images scope, and returns selected DB images", async () => {
		const handler = await loadHandler();
		const event = {};

		await expect(handler(event)).resolves.toEqual({
			uploadedImages: [
				{
					imageId: "image-1",
					imageUrl: "https://images.example.com/image-1.jpg",
				},
			],
			errors: [],
		});

		expect(mockAuthenticateRequest).toHaveBeenCalledWith(event);
		expect(mockRequireScope).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			"images:write",
		);
		expect(mockSelectDbImagesForContext).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			{
				selectedImageLimit: undefined,
			},
		);
	});

	it("passes through a valid image limit", async () => {
		mockReadBody.mockResolvedValue({ imageLimit: 3 });
		const handler = await loadHandler();

		await expect(handler({})).resolves.toMatchObject({
			uploadedImages: expect.any(Array),
		});

		expect(mockSelectDbImagesForContext).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			{
				selectedImageLimit: 3,
			},
		);
	});

	it("rejects invalid image limits", async () => {
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockReadBody.mockResolvedValue({ imageLimit: 0 });
		const handler = await loadHandler();

		await expect(handler({})).rejects.toMatchObject({
			statusCode: 400,
			message: "imageLimit must be an integer between 1 and 25",
		});
		expect(mockSelectDbImagesForContext).not.toHaveBeenCalled();

		consoleError.mockRestore();
	});

	it("wraps helper errors with the route error shape", async () => {
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockSelectDbImagesForContext.mockRejectedValueOnce(new Error("rpc failed"));
		const handler = await loadHandler();

		await expect(handler({})).rejects.toMatchObject({
			statusCode: 500,
			message: "rpc failed",
		});

		consoleError.mockRestore();
	});
});
