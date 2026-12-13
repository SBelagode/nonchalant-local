import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Row = { id: number; name: string };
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

import { getLlmModel } from "./get-llm-model";

describe("getLlmModel", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns model when found", async () => {
		const row: Row = { id: 1, name: "gpt-4" };
		mockMaybeSingle.mockResolvedValueOnce({ data: row, error: null });

		const result = await getLlmModel(1);

		expect(result).toEqual(row);
	});

	it("throws error if Supabase returns an error", async () => {
		const err = { message: "Database error", details: "Connection failed", hint: "", code: "500" };
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: err });
		expect(getLlmModel(1)).rejects.toMatchObject(err);
	});

	it("throws error if model not found", async () => {
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

		expect(getLlmModel(999)).rejects.toThrow("LLM Model not found with llmModelId 999");
	});
});
