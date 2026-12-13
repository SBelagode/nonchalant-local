import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { AuthPrincipal } from "~/utils/authenticate-request";

const mockReadBody = jest.fn<() => Promise<unknown>>();
const mockAuthenticateRequest = jest.fn<(...args: unknown[]) => Promise<AuthPrincipal>>();
const mockCreateRequestDbContext = jest.fn<(...args: unknown[]) => unknown>();
const mockRequireScope = jest.fn<(...args: unknown[]) => void>();
const mockGenerateObject = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockFetch = jest.fn<typeof fetch>();
function mockCreateError(input: {
	statusCode?: number;
	statusMessage?: string;
	message?: string;
	data?: unknown;
}) {
	return Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input);
}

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
jest.mock("@ai-sdk/openai", () => ({
	createOpenAI: () => ({ responses: () => "mocked-model" }),
}));
jest.mock("ai", () => ({
	generateObject: (...args: unknown[]) => mockGenerateObject(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;
(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody;

const originalFetch = globalThis.fetch;
const principal: AuthPrincipal = {
	type: "machine",
	authClientRowId: 1,
	clientId: "test-client",
	token: "test-token",
	scopes: ["captions:write"],
};

function captionId(index: number) {
	return `abcdef00-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function mockCaptions(rows: Array<{ id: string; content: string | null }>) {
	const filter = jest.fn(async (_column: string, ids: string[]) => ({
		// Deliberately return database rows in a different order than the request.
		data: rows.filter((row) => ids.includes(row.id)).reverse(),
		error: null as unknown,
	}));
	const select = jest.fn(() => ({ in: filter }));
	const from = jest.fn(() => ({ select }));
	mockCreateRequestDbContext.mockReturnValue({ ...principal, supabase: { from } });
	return { from, select, filter };
}

function mockEmbeddings(vectors: Record<string, number[]>) {
	mockFetch.mockImplementation(async (_url, init) => {
		const { input } = JSON.parse(init?.body as string) as { input: string[] };
		return new Response(
			JSON.stringify({
				data: input.map((text, index) => ({ index, embedding: vectors[text] })).reverse(),
			}),
			{ status: 200 },
		);
	});
}

function namingBuckets(prompt: string) {
	return JSON.parse(prompt.slice(prompt.indexOf("{"))).buckets as Array<{
		id: string;
		captions: Array<{ caption: string }>;
	}>;
}

async function request(body: unknown) {
	mockReadBody.mockResolvedValue(body);
	const { default: handler } = await import("./deduplicate-caption-array.post");
	return (handler as (event: unknown) => Promise<Record<string, string[]>>)({});
}

describe("POST /pipeline/deduplicate-caption-array", () => {
	beforeEach(() => {
		jest.resetAllMocks();
		process.env.OPENAI_API_KEY = "test-openai-key";
		globalThis.fetch = mockFetch;
		jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockAuthenticateRequest.mockResolvedValue(principal);
		mockCaptions([]);
		mockGenerateObject.mockImplementation(async (options) => ({
			object: {
				names: namingBuckets((options as { prompt: string }).prompt).map(({ id }) => ({
					id,
					name: "Campus Panic",
				})),
			},
		}));
	});

	afterEach(() => {
		globalThis.fetch = originalFetch;
		jest.restoreAllMocks();
	});

	it("uses the shared clustering and naming logic, retaining every unique ID", async () => {
		const ids = [1, 2, 3, 4, 5].map(captionId);
		const { filter } = mockCaptions(ids.map((id, index) => ({ id, content: ` joke ${index} ` })));
		mockEmbeddings({
			"joke 0": [1, 0],
			"joke 1": [1, 0],
			"joke 2": [0, 1],
			"joke 3": [0, 1],
			"joke 4": [-1, -1],
		});

		const result = await request([` ${ids[0].toUpperCase()} `, ...ids.slice(1), ids[0]]);

		expect(result).toEqual({
			"Campus Panic": ids.slice(0, 2),
			"Campus Panic (2)": ids.slice(2, 4),
			Other: [ids[4]],
		});
		expect(filter).toHaveBeenCalledWith("id", ids);
		expect(mockRequireScope).toHaveBeenCalledWith(principal, "captions:write");
		expect(mockGenerateObject).toHaveBeenCalledWith(
			expect.objectContaining({
				prompt: expect.stringContaining('"id": "hdbscan-1"'),
			}),
		);
	});

	it.each(
		[undefined, null, {}, { captionIds: [captionId(1)] }, "text", []].map((body) => ({ body })),
	)("rejects a body that is not a non-empty raw array: $body", async ({ body }) => {
		await expect(request(body)).rejects.toMatchObject({ statusCode: 400 });
		expect(mockFetch).not.toHaveBeenCalled();
		expect(mockGenerateObject).not.toHaveBeenCalled();
	});

	it.each([null, 42, {}, "", "not-a-uuid"])("rejects invalid caption ID %p", async (id) => {
		const { from } = mockCaptions([]);
		await expect(request([captionId(1), id])).rejects.toMatchObject({
			statusCode: 400,
			message: "Caption ID at index 1 must be a UUID string",
		});
		expect(from).not.toHaveBeenCalled();
	});

	it("rejects more than 500 supplied IDs before querying captions", async () => {
		const { from } = mockCaptions([]);
		await expect(
			request(Array.from({ length: 501 }, (_, i) => captionId(i))),
		).rejects.toMatchObject({ statusCode: 400 });
		expect(from).not.toHaveBeenCalled();
	});

	it("does not run deduplication for an unauthenticated request", async () => {
		mockAuthenticateRequest.mockRejectedValueOnce(
			Object.assign(new Error("Unauthorized"), {
				statusCode: 401,
			}),
		);
		await expect(request([captionId(1)])).rejects.toMatchObject({ statusCode: 401 });
		expect(mockCreateRequestDbContext).not.toHaveBeenCalled();
		expect(mockReadBody).not.toHaveBeenCalled();
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it("enforces the existing dedupe permission before reading captions", async () => {
		const { from } = mockCaptions([]);
		mockRequireScope.mockImplementationOnce(() => {
			throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
		});
		await expect(request([captionId(1)])).rejects.toMatchObject({ statusCode: 403 });
		expect(mockReadBody).not.toHaveBeenCalled();
		expect(from).not.toHaveBeenCalled();
	});

	it("reports missing or inaccessible IDs before calling AI providers", async () => {
		mockCaptions([{ id: captionId(1), content: "A joke" }]);
		await expect(request([captionId(1), captionId(2)])).rejects.toMatchObject({
			statusCode: 404,
			data: { missingCaptionIds: [captionId(2)] },
		});
		expect(mockFetch).not.toHaveBeenCalled();
		expect(mockGenerateObject).not.toHaveBeenCalled();
	});

	it("reports database failures instead of treating them as missing captions", async () => {
		const { filter } = mockCaptions([]);
		filter.mockResolvedValueOnce({ data: [], error: { message: "Database unavailable" } });
		await expect(request([captionId(1)])).rejects.toMatchObject({
			statusCode: 500,
			message: "Failed to fetch captions",
		});
		expect(mockFetch).not.toHaveBeenCalled();
	});

	it.each([null, "   "])(
		"retains a single empty caption (%p) without AI calls",
		async (content) => {
			mockCaptions([{ id: captionId(1), content }]);
			await expect(request([captionId(1)])).resolves.toEqual({ Other: [captionId(1)] });
			expect(mockFetch).not.toHaveBeenCalled();
			expect(mockGenerateObject).not.toHaveBeenCalled();
		},
	);

	it("keeps unrelated captions in Other and skips group naming", async () => {
		mockCaptions([1, 2].map((i) => ({ id: captionId(i), content: `joke ${i}` })));
		mockEmbeddings({ "joke 1": [1, 0], "joke 2": [0, 1] });
		await expect(request([captionId(1), captionId(2)])).resolves.toEqual({
			Other: [captionId(1), captionId(2)],
		});
		expect(mockGenerateObject).not.toHaveBeenCalled();
	});

	it("batches database reads and group naming without losing IDs or overwriting names", async () => {
		const ids = Array.from({ length: 202 }, (_, i) => captionId(i));
		const rows = ids.map((id, i) => ({ id, content: `joke ${Math.floor(i / 2)}` }));
		const { filter } = mockCaptions(rows);
		mockEmbeddings(
			Object.fromEntries(
				Array.from({ length: 101 }, (_, i) => [
					`joke ${i}`,
					Array.from({ length: 101 }, (_, j) => (i === j ? 1 : 0)),
				]),
			),
		);

		const result = await request(ids);

		expect(Object.keys(result)).toHaveLength(101);
		expect(Object.values(result).flat()).toEqual(ids);
		expect(result["Campus Panic (101)"]).toEqual(ids.slice(200));
		expect(filter.mock.calls.map(([, batch]) => batch.length)).toEqual([100, 100, 2]);
		expect(
			mockGenerateObject.mock.calls.map(
				([options]) => namingBuckets((options as { prompt: string }).prompt).length,
			),
		).toEqual([100, 1]);
	});

	it("accepts 500 captions and limits only the naming sample for a large group", async () => {
		const ids = Array.from({ length: 500 }, (_, i) => captionId(i));
		const { filter } = mockCaptions(ids.map((id) => ({ id, content: "Same joke" })));
		mockEmbeddings({ "Same joke": [1, 0] });

		await expect(request(ids)).resolves.toEqual({ "Campus Panic": ids });

		expect(filter).toHaveBeenCalledTimes(5);
		const [options] = mockGenerateObject.mock.calls[0];
		expect(namingBuckets((options as { prompt: string }).prompt)[0].captions).toHaveLength(50);
	});

	it("preserves upstream embedding errors", async () => {
		mockCaptions([{ id: captionId(1), content: "A joke" }]);
		mockFetch.mockResolvedValueOnce(
			new Response(
				JSON.stringify({
					error: { message: "Provider unavailable" },
				}),
				{ status: 503 },
			),
		);
		await expect(request([captionId(1)])).rejects.toMatchObject({
			statusCode: 502,
			message: "Provider unavailable",
		});
		expect(mockGenerateObject).not.toHaveBeenCalled();
	});

	it("reports naming failures instead of returning incomplete groups", async () => {
		mockCaptions([1, 2].map((i) => ({ id: captionId(i), content: "Same joke" })));
		mockEmbeddings({ "Same joke": [1, 0] });
		mockGenerateObject.mockRejectedValueOnce(new Error("Naming unavailable"));
		await expect(request([captionId(1), captionId(2)])).rejects.toMatchObject({
			statusCode: 500,
			message: "Naming unavailable",
		});
	});
});
