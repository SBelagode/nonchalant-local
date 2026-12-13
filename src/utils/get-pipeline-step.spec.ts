import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type QueryResult<T> = {
	data: T | null;
	error: { message: string } | null;
};

const mockFrom = jest.fn(() => mockChain);
const mockSelect = jest.fn(() => mockChain);
const mockEq = jest.fn(() => mockChain);
const mockMaybeSingle: jest.MockedFunction<
	() => Promise<QueryResult<{ id: number; name: string }>>
> = jest.fn();

const mockChain = {
	select: mockSelect,
	eq: mockEq,
	maybeSingle: mockMaybeSingle,
};

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({ from: mockFrom })),
}));

import { getPipelineStepById, getPipelineStepByName } from "./get-pipeline-step";

describe("getPipelineStepByName", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns data when pipeline step name exists", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: { id: 1, name: "generate-caption" },
			error: null,
		});

		await expect(getPipelineStepByName("generate-caption")).resolves.toEqual({
			id: 1,
			name: "generate-caption",
		});
	});

	it("throws Supabase error when name query fails", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: null,
			error: { message: "name query failed" },
		});

		await expect(getPipelineStepByName("bad")).rejects.toMatchObject({
			message: "name query failed",
		});
	});

	it("throws when no row exists for name", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: null,
			error: null,
		});

		await expect(getPipelineStepByName("missing")).rejects.toThrow(
			"Pipeline Step not found with name missing",
		);
	});
});

describe("getPipelineStepById", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns data when id exists", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: { id: 9, name: "moderation" },
			error: null,
		});

		await expect(getPipelineStepById(9)).resolves.toEqual({
			id: 9,
			name: "moderation",
		});
	});

	it("throws Supabase error when id query fails", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: null,
			error: { message: "id query failed" },
		});

		await expect(getPipelineStepById(9)).rejects.toMatchObject({ message: "id query failed" });
	});

	it("throws when no row exists for id", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: null,
			error: null,
		});

		await expect(getPipelineStepById(404)).rejects.toThrow("Pipeline Step not found with ID 404");
	});
});
