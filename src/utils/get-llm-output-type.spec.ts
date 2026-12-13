import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockMaybeSingle = jest.fn();
const mockEq = jest.fn(() => ({ maybeSingle: mockMaybeSingle }));
const mockSelect = jest.fn(() => ({ eq: mockEq }));
const mockFrom = jest.fn(() => ({ select: mockSelect }));

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({ from: mockFrom })),
}));

import { getLlmOutputType } from "./get-llm-output-type";

describe("getLlmOutputType", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("should return the record when found", async () => {
		const expectedRow = { id: 1, name: "text" };
		mockMaybeSingle.mockResolvedValueOnce({ data: expectedRow, error: null });

		const result = await getLlmOutputType(1);

		expect(result).toEqual(expectedRow);
	});

	it("should throw the Supabase error if query fails", async () => {
		const supabaseError = { message: "query failed" };
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: supabaseError });

		const act = () => getLlmOutputType(1);

		await expect(act()).rejects.toMatchObject(supabaseError);
	});

	it("should throw an error when no record is found", async () => {
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });
		const expectedMessage = "LLM Output Type not found with ID 1";

		const act = () => getLlmOutputType(1);

		await expect(act()).rejects.toThrow(expectedMessage);
	});
});
