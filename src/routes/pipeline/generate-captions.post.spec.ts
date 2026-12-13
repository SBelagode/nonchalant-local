import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockReadBody = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockAuthenticate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockScope = jest.fn();
const mockContext = jest.fn();
const mockNormalize = jest.fn();
const mockSubmit = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockHeader = jest.fn();
const mockStatus = jest.fn();
const mockRequestHeader = jest.fn();
jest.mock("h3", () => ({
	createError: (input: object) => Object.assign(new Error(), input),
	getRequestHeader: (...args: unknown[]) => mockRequestHeader(...args),
	setResponseHeader: (...args: unknown[]) => mockHeader(...args),
	setResponseStatus: (...args: unknown[]) => mockStatus(...args),
}));
jest.mock("~/utils/authenticate-request", () => ({
	authenticateRequest: (...args: unknown[]) => mockAuthenticate(...args),
	requireScope: (...args: unknown[]) => mockScope(...args),
}));
jest.mock("~/utils/request-db-context", () => ({
	createRequestDbContext: (...args: unknown[]) => mockContext(...args),
}));
jest.mock("~/utils/caption-image-set", () => ({
	normalizeGenerateCaptionsForImageSetBody: (...args: unknown[]) => mockNormalize(...args),
}));
jest.mock("~/utils/caption-jobs", () => ({
	submitCaptionJob: (...args: unknown[]) => mockSubmit(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

describe("POST /pipeline/generate-captions", () => {
	const principal = { type: "machine", clientId: "client-1", scopes: ["captions:write"] };
	const input = {
		studyImageSetId: 11,
		studyId: 22,
		humorFlavorSlug: "dry-campus-roasts",
		topics: [],
	};
	const job = { jobId: "job-1", statusUrl: "/pipeline/caption-job/job-1" };
	beforeEach(() => {
		jest.resetAllMocks();
		mockAuthenticate.mockResolvedValue(principal);
		mockContext.mockReturnValue(principal);
		mockReadBody.mockResolvedValue(input);
		mockNormalize.mockReturnValue(input);
		mockSubmit.mockResolvedValue(job);
		mockRequestHeader.mockReturnValue("request-1");
	});
	it("replaces the synchronous response with an accepted job and Location header", async () => {
		const { default: handler } = await import("./generate-captions.post");
		const event = {} as never;
		await expect(handler(event)).resolves.toEqual(job);
		expect(mockScope).toHaveBeenCalledWith(principal, "captions:write");
		expect(mockSubmit).toHaveBeenCalledWith(principal, input, "request-1");
		expect(mockStatus).toHaveBeenCalledWith(event, 202);
		expect(mockHeader).toHaveBeenCalledWith(event, "Location", job.statusUrl);
		expect(mockHeader).toHaveBeenCalledWith(event, "Cache-Control", "no-store");
	});
	it("never submits when authorization fails", async () => {
		mockScope.mockImplementation(() => {
			throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
		});
		const { default: handler } = await import("./generate-captions.post");
		await expect(handler({} as never)).rejects.toMatchObject({ statusCode: 403 });
		expect(mockSubmit).not.toHaveBeenCalled();
	});
	it("does not return 202 if durable job creation fails", async () => {
		mockSubmit.mockRejectedValue(new Error("Database unavailable"));
		const { default: handler } = await import("./generate-captions.post");
		await expect(handler({} as never)).rejects.toMatchObject({ statusCode: 500 });
		expect(mockStatus).not.toHaveBeenCalled();
	});
});
