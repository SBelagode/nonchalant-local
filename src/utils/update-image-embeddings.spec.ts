/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type QueryResult = {
	data: unknown[] | null;
	error: { message: string } | null;
};

const mockFrom = jest.fn();
const mockSelect = jest.fn();
const mockIs = jest.fn();
const mockOrder = jest.fn();
const mockLimit = jest.fn();
const mockNot = jest.fn();
const mockUpdate = jest.fn();
const mockEq = jest.fn();
const mockEmbedText = jest.fn();
const mockRequireServiceRoleAuditUserId = jest.fn();
const mockWithUpdateAuditFields = jest.fn();

let queryResults: QueryResult[] = [];

const mockChain = {
	select: mockSelect,
	is: mockIs,
	order: mockOrder,
	limit: mockLimit,
	not: mockNot,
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

jest.mock("./embeddings.ts", () => ({
	__esModule: true,
	embedText: (...args: unknown[]) => mockEmbedText(...args),
}));

jest.mock("./audit-fields.ts", () => ({
	__esModule: true,
	requireServiceRoleAuditUserId: (...args: unknown[]) => mockRequireServiceRoleAuditUserId(...args),
	withUpdateAuditFields: (...args: unknown[]) => mockWithUpdateAuditFields(...args),
}));

import { backfillImageEmbeddings } from "./update-image-embeddings";

describe("backfillImageEmbeddings", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.SUPABASE_URL = "https://test.supabase.co";
		process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";

		queryResults = [
			{
				data: [
					{
						id: "img-2",
						image_description: "A cat wearing sunglasses",
						celebrity_recognition: '{"content":[]}',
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
		mockOrder.mockReturnValue(mockChain);
		mockLimit.mockReturnValue(mockChain);
		mockNot.mockReturnValue(mockChain);
		mockUpdate.mockReturnValue(mockChain);
		mockEq.mockResolvedValue({ error: null });
		mockEmbedText.mockResolvedValue([0.1, 0.2, 0.3]);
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

	it("backfills eligible rows and skips rows missing required fields via query filters", async () => {
		await expect(backfillImageEmbeddings(1)).resolves.toBeUndefined();

		expect(mockNot).toHaveBeenCalledWith("image_description", "is", null);
		expect(mockNot).toHaveBeenCalledWith("celebrity_recognition", "is", null);
		expect(mockEmbedText).toHaveBeenCalledWith("A cat wearing sunglasses");
		expect(mockEq).toHaveBeenCalledWith("id", "img-2");
	});
});
