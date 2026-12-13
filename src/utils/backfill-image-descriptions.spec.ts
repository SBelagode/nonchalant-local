/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type QueryResult = {
	data: unknown[] | null;
	error: { message: string } | null;
};

const mockFrom = jest.fn();
const mockSelect = jest.fn();
const mockIs = jest.fn();
const mockNot = jest.fn();
const mockOrder = jest.fn();
const mockLimit = jest.fn();
const mockGt = jest.fn();
const mockUpdate = jest.fn();
const mockEq = jest.fn();
const mockGenerateText = jest.fn();
const mockOpenAIModel = jest.fn(() => "mocked-openai-model");
const mockRequireServiceRoleAuditUserId = jest.fn();
const mockWithUpdateAuditFields = jest.fn();

let queryResults: QueryResult[] = [];

function createDeferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});

	return { promise, resolve, reject };
}

const mockChain = {
	select: mockSelect,
	is: mockIs,
	not: mockNot,
	order: mockOrder,
	limit: mockLimit,
	gt: mockGt,
	update: mockUpdate,
	eq: mockEq,
	then: (
		onFulfilled?: (value: QueryResult) => unknown,
		onRejected?: (reason: unknown) => unknown,
	) => {
		const nextResult = queryResults.shift() ?? { data: [], error: null };
		return Promise.resolve(nextResult).then(onFulfilled, onRejected);
	},
};

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({
		from: mockFrom,
	})),
}));

jest.mock("@ai-sdk/openai", () => ({
	__esModule: true,
	createOpenAI: jest.fn(() => mockOpenAIModel),
}));

jest.mock("ai", () => ({
	__esModule: true,
	generateText: (...args: unknown[]) => mockGenerateText(...args),
}));

jest.mock("./audit-fields.ts", () => ({
	__esModule: true,
	requireServiceRoleAuditUserId: (...args: unknown[]) => mockRequireServiceRoleAuditUserId(...args),
	withUpdateAuditFields: (...args: unknown[]) => mockWithUpdateAuditFields(...args),
}));

import { backfillImageDescriptions } from "./backfill-image-descriptions";

describe("backfillImageDescriptions", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";

		queryResults = [
			{
				data: [
					{
						id: "img-1",
						url: "https://example.com/image.jpg",
						celebrity_recognition: null,
					},
				],
				error: null,
			},
			{
				data: [],
				error: null,
			},
		];

		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockIs.mockReturnValue(mockChain);
		mockNot.mockReturnValue(mockChain);
		mockOrder.mockReturnValue(mockChain);
		mockLimit.mockReturnValue(mockChain);
		mockGt.mockReturnValue(mockChain);
		mockUpdate.mockReturnValue(mockChain);
		mockEq.mockResolvedValue({ error: null });
		mockGenerateText.mockResolvedValue({ text: "Generated description" });
		mockRequireServiceRoleAuditUserId.mockResolvedValue("audit-user-1");
		mockWithUpdateAuditFields.mockImplementation(
			(row: Record<string, unknown>, userId: string) => ({
				...row,
				modified_by_user_id: userId,
			}),
		);

		jest.spyOn(console, "error").mockImplementation(() => undefined);
		jest.spyOn(console, "log").mockImplementation(() => undefined);
	});

	it("fails when celebrity_recognition is null", async () => {
		await expect(backfillImageDescriptions(1)).rejects.toThrow(
			"Failed to backfill image descriptions for ids: img-1",
		);

		expect(mockGenerateText).not.toHaveBeenCalled();
		expect(mockUpdate).not.toHaveBeenCalled();
	});

	it("processes images concurrently when concurrency is greater than one", async () => {
		const firstResponse = createDeferred<{ text: string }>();
		const secondResponse = createDeferred<{ text: string }>();
		const started = createDeferred<void>();
		let startedCount = 0;

		queryResults = [
			{
				data: [
					{
						id: "img-1",
						url: "https://example.com/1.jpg",
						celebrity_recognition: '{"content":["one"]}',
					},
					{
						id: "img-2",
						url: "https://example.com/2.jpg",
						celebrity_recognition: '{"content":["two"]}',
					},
				],
				error: null,
			},
			{
				data: [],
				error: null,
			},
		];

		mockGenerateText
			.mockImplementationOnce(() => {
				startedCount += 1;
				return firstResponse.promise;
			})
			.mockImplementationOnce(() => {
				startedCount += 1;
				if (startedCount === 2) {
					started.resolve();
				}

				return secondResponse.promise;
			});

		const backfillPromise = backfillImageDescriptions({ batchSize: 2, concurrency: 2 });

		await started.promise;

		expect(mockGenerateText).toHaveBeenCalledTimes(2);

		firstResponse.resolve({ text: "description one" });
		secondResponse.resolve({ text: "description two" });

		await expect(backfillPromise).resolves.toBeUndefined();
		expect(mockEq).toHaveBeenCalledTimes(2);
	});
});
