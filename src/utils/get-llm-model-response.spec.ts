import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Row = { id: number; response: string };
type Result<T> = {
	data: T | null;
	error: { message: string; details?: string; hint?: string; code?: string } | null;
};

const mockMaybeSingle: jest.MockedFunction<() => Promise<Result<Row>>> = jest.fn();
const mockEq = jest.fn();
const mockSelect = jest.fn();
const mockFrom = jest.fn();

const mockChain = {
	select: mockSelect,
	eq: mockEq,
	maybeSingle: mockMaybeSingle,
};

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({ from: mockFrom })),
}));

import { getLlmModelResponse } from "./get-llm-model-response";

describe("getLlmModelResponse", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns model response when found", async () => {
		const row: Row = { id: 1, response: "test" };
		mockMaybeSingle.mockResolvedValueOnce({ data: row, error: null });

		const result = await getLlmModelResponse("1");
		expect(result).toEqual(row);
	});

	it("returns model response when found but response is null", async () => {
		const row: Row = { id: 1, response: "" };
		mockMaybeSingle.mockResolvedValueOnce({ data: row, error: null });

		const result = await getLlmModelResponse("1");
		expect(result).toEqual(row);
	});

	it("throws error if Supabase returns an error", async () => {
		const err = { message: "Database error", details: "Connection failed", hint: "", code: "500" };
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: err });
		expect(getLlmModelResponse("1")).rejects.toMatchObject(err);
	});

	it("throws error if model response not found", async () => {
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

		expect(getLlmModelResponse("999")).rejects.toThrow(
			"LLM Model Response not found with llmModelResponseId 999",
		);
	});
});
