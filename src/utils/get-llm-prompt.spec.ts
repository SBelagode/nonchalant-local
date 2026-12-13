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

const mockGetLlmPromptType: jest.MockedFunction<(name: string) => Promise<Row>> = jest.fn();
jest.mock("./get-llm-prompt-type", () => ({
	__esModule: true,
	getLlmPromptType: mockGetLlmPromptType,
}));

import { getLlmPrompt, getLlmPromptById } from "./get-llm-prompt";

describe("getLlmPrompt", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns prompt when found", async () => {
		const promptTypeRow = { id: 5, name: "caption" };
		const expectedPrompt: Row = { id: 1, name: "test-prompt" };

		mockGetLlmPromptType.mockResolvedValueOnce(promptTypeRow);
		mockMaybeSingle.mockResolvedValueOnce({ data: expectedPrompt, error: null });

		const result = await getLlmPrompt(10, 20, "caption");

		expect(mockGetLlmPromptType).toHaveBeenCalledWith("caption");
		expect(mockFrom).toHaveBeenCalledWith("llm_prompts");
		expect(mockSelect).toHaveBeenCalled();
		expect(mockEq).toHaveBeenCalledWith("humor_flavor_id", 10);
		expect(mockEq).toHaveBeenCalledWith("pipeline_step_id", 20);
		expect(mockEq).toHaveBeenCalledWith("llm_prompt_type_id", 5);
		expect(result).toEqual(expectedPrompt);
	});

	it("throws error if getLlmPromptType fails", async () => {
		const promptTypeError = new Error("Prompt type not found");
		mockGetLlmPromptType.mockRejectedValueOnce(promptTypeError);

		const act = () => getLlmPrompt(10, 20, "invalid-type");

		await expect(act()).rejects.toThrow(promptTypeError);
	});

	it("throws error if Supabase returns an error", async () => {
		const promptTypeRow = { id: 5, name: "caption" };
		const supabaseError = {
			message: "Database error",
			details: "Connection failed",
			hint: "",
			code: "500",
		};

		mockGetLlmPromptType.mockResolvedValueOnce(promptTypeRow);
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: supabaseError });

		const act = () => getLlmPrompt(10, 20, "caption");

		await expect(act()).rejects.toMatchObject(supabaseError);
	});

	it("throws error if prompt not found", async () => {
		const promptTypeRow = { id: 5, name: "caption" };
		const expectedMessage =
			"LLM Prompt not found with humorFlavorId 10, pipelineStepId 20, and llmPromptTypeId 5";

		mockGetLlmPromptType.mockResolvedValueOnce(promptTypeRow);
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

		const act = () => getLlmPrompt(10, 20, "caption");

		await expect(act()).rejects.toThrow(expectedMessage);
	});
});

describe("getLlmPromptById", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns prompt when found", async () => {
		const expectedPrompt: Row = { id: 1, name: "test-prompt" };
		mockMaybeSingle.mockResolvedValueOnce({ data: expectedPrompt, error: null });

		const result = await getLlmPromptById(1);

		expect(mockFrom).toHaveBeenCalledWith("llm_prompts");
		expect(mockSelect).toHaveBeenCalled();
		expect(mockEq).toHaveBeenCalledWith("id", 1);
		expect(result).toEqual(expectedPrompt);
	});

	it("throws error if Supabase returns an error", async () => {
		const supabaseError = {
			message: "Database error",
			details: "Connection failed",
			hint: "",
			code: "500",
		};
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: supabaseError });

		const act = () => getLlmPromptById(1);

		await expect(act()).rejects.toMatchObject(supabaseError);
	});

	it("throws error if prompt not found", async () => {
		const expectedMessage = "LLM Prompt not found with llmPromptId 999";
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

		const act = () => getLlmPromptById(999);

		await expect(act()).rejects.toThrow(expectedMessage);
	});
});
