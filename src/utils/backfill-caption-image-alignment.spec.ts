/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type QueryResult = {
	data: unknown[] | null;
	error: { message: string } | null;
};

const mockFrom = jest.fn();
const mockSelect = jest.fn();
const mockOr = jest.fn();
const mockNot = jest.fn();
const mockOrder = jest.fn();
const mockLimit = jest.fn();
const mockGt = jest.fn();
const mockIn = jest.fn();
const mockGenerateObject = jest.fn();
const mockResponses = jest.fn(() => "mocked-openai-response-model");
const mockRequireServiceRoleAuditUserId = jest.fn();
const mockWithUpdateAuditFields = jest.fn();

let queryResults: QueryResult[] = [];

const mockChain = {
	select: mockSelect,
	or: mockOr,
	not: mockNot,
	order: mockOrder,
	limit: mockLimit,
	gt: mockGt,
	in: mockIn,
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
	createOpenAI: jest.fn(() => ({
		responses: (...args: unknown[]) => mockResponses(...args),
	})),
}));

jest.mock("ai", () => ({
	__esModule: true,
	APICallError: {
		isInstance: () => false,
	},
	generateObject: (...args: unknown[]) => mockGenerateObject(...args),
}));

jest.mock("./audit-fields.ts", () => ({
	__esModule: true,
	requireServiceRoleAuditUserId: (...args: unknown[]) => mockRequireServiceRoleAuditUserId(...args),
	withUpdateAuditFields: (...args: unknown[]) => mockWithUpdateAuditFields(...args),
}));

import { backfillCaptionImageAlignment } from "./backfill-caption-image-alignment";

describe("backfillCaptionImageAlignment", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.SUPABASE_URL = "https://test.supabase.co";
		process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
		process.env.OPENAI_API_KEY = "test-openai-key";

		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockOr.mockReturnValue(mockChain);
		mockNot.mockReturnValue(mockChain);
		mockOrder.mockReturnValue(mockChain);
		mockLimit.mockReturnValue(mockChain);
		mockGt.mockReturnValue(mockChain);
		mockIn.mockReturnValue(mockChain);
		mockGenerateObject.mockResolvedValue({
			object: {
				alignment_score: 0.8,
				emotional_match: "high",
				reaction_exploitation: "strong",
				mismatch_type: "none",
				humor_mechanism: "reaction image",
				improvement_suggestions: [],
			},
		});
		mockRequireServiceRoleAuditUserId.mockResolvedValue("audit-user-1");
		mockWithUpdateAuditFields.mockImplementation(
			(row: Record<string, unknown>, userId: string) => ({
				...row,
				modified_by_user_id: userId,
			}),
		);

		jest.spyOn(console, "error").mockImplementation(() => undefined);
		jest.spyOn(console, "log").mockImplementation(() => undefined);
		jest.spyOn(console, "warn").mockImplementation(() => undefined);
	});

	it("fails when images.image_description is null", async () => {
		queryResults = [
			{
				data: [{ id: "caption-1", content: "caption text", image_id: "img-1" }],
				error: null,
			},
			{
				data: [
					{
						id: "img-1",
						image_description: null,
						celebrity_recognition: '{"content":[]}',
					},
				],
				error: null,
			},
		];

		await expect(
			backfillCaptionImageAlignment({
				scope: "all",
				batchSize: 1,
				concurrency: 1,
				requestsPerMinute: 1,
			}),
		).rejects.toThrow(
			"Cannot backfill caption image alignment when required image fields are NULL. Missing images.image_description for ids: img-1. Missing images.celebrity_recognition for ids: none.",
		);

		expect(mockGenerateObject).not.toHaveBeenCalled();
	});

	it("fails when images.celebrity_recognition is null", async () => {
		queryResults = [
			{
				data: [{ id: "caption-1", content: "caption text", image_id: "img-1" }],
				error: null,
			},
			{
				data: [
					{
						id: "img-1",
						image_description: "A person reacting dramatically",
						celebrity_recognition: null,
					},
				],
				error: null,
			},
		];

		await expect(
			backfillCaptionImageAlignment({
				scope: "all",
				batchSize: 1,
				concurrency: 1,
				requestsPerMinute: 1,
			}),
		).rejects.toThrow(
			"Cannot backfill caption image alignment when required image fields are NULL. Missing images.image_description for ids: none. Missing images.celebrity_recognition for ids: img-1.",
		);

		expect(mockGenerateObject).not.toHaveBeenCalled();
	});
});
