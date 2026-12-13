import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockReadBody = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAuthenticateRequest = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRequireScope = jest.fn<(...args: unknown[]) => void>();
const mockCreateRequestDbContext = jest.fn<(...args: unknown[]) => unknown>();
const mockNormalizeCreateStudyBody = jest.fn<(...args: unknown[]) => unknown>();
const mockCreateStudyForContext = jest.fn<(...args: unknown[]) => Promise<unknown>>();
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
	normalizeCreateStudyBody: (...args: unknown[]) => mockNormalizeCreateStudyBody(...args),
	createStudyForContext: (...args: unknown[]) => mockCreateStudyForContext(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

async function loadHandler() {
	const { default: handler } = await import("./create-study.post");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("create-study route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockReadBody.mockResolvedValue({
			startDatetimeUtc: "2026-07-13T12:00:00Z",
			endDatetimeUtc: "2026-07-14T12:00:00Z",
			slug: "custom-study",
			isHidden: true,
		});
		mockNormalizeCreateStudyBody.mockReturnValue({
			startDatetimeUtc: "2026-07-13T12:00:00Z",
			endDatetimeUtc: "2026-07-14T12:00:00Z",
			slug: "custom-study",
			description: "Image caption batch for custom-study",
			isHidden: true,
		});
		const principal = {
			type: "machine",
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
		};
		mockAuthenticateRequest.mockResolvedValue(principal);
		mockCreateRequestDbContext.mockReturnValue({ ...principal, supabase: { from: jest.fn() } });
		mockCreateStudyForContext.mockResolvedValue({
			studyId: 22,
			studySlug: "custom-study",
			studyStartDatetimeUtc: "2026-07-13T12:00:00Z",
			studyEndDatetimeUtc: "2026-07-14T12:00:00Z",
		});
	});

	it("authenticates, requires captions scope, and creates a study", async () => {
		const handler = await loadHandler();
		const event = {};

		await expect(handler(event)).resolves.toEqual({
			studyId: 22,
			studySlug: "custom-study",
			studyStartDatetimeUtc: "2026-07-13T12:00:00Z",
			studyEndDatetimeUtc: "2026-07-14T12:00:00Z",
		});

		expect(mockAuthenticateRequest).toHaveBeenCalledWith(event);
		expect(mockRequireScope).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			"captions:write",
		);
		expect(mockNormalizeCreateStudyBody).toHaveBeenCalledWith({
			startDatetimeUtc: "2026-07-13T12:00:00Z",
			endDatetimeUtc: "2026-07-14T12:00:00Z",
			slug: "custom-study",
			isHidden: true,
		});
		expect(mockCreateStudyForContext).toHaveBeenCalledWith(
			expect.objectContaining({ clientId: "ncl_machine" }),
			{
				startDatetimeUtc: "2026-07-13T12:00:00Z",
				endDatetimeUtc: "2026-07-14T12:00:00Z",
				slug: "custom-study",
				description: "Image caption batch for custom-study",
				isHidden: true,
			},
		);
	});
});
