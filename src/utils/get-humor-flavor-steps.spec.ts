import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type ListResult<T> = {
	data: T[] | null;
	error: { message: string } | null;
};

type SingleResult<T> = {
	data: T | null;
	error: { message: string } | null;
};

const mockFrom = jest.fn(() => mockChain);
const mockSelect = jest.fn(() => mockChain);
const mockEq = jest.fn(() => mockEqChain);
const mockOrder: jest.MockedFunction<() => Promise<ListResult<{ id: number }>>> = jest.fn();
const mockMaybeSingle: jest.MockedFunction<() => Promise<SingleResult<{ id: number }>>> = jest.fn();

const mockEqChain = {
	order: mockOrder,
	maybeSingle: mockMaybeSingle,
};

const mockChain = {
	select: mockSelect,
	eq: mockEq,
};

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({ from: mockFrom })),
}));

import { getHumorFlavorStepById, getHumorFlavorSteps } from "./get-humor-flavor-steps";

describe("getHumorFlavorSteps", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockEqChain);
	});

	it("returns ordered data when steps exist", async () => {
		mockOrder.mockResolvedValueOnce({
			data: [{ id: 1 }, { id: 2 }],
			error: null,
		});

		await expect(getHumorFlavorSteps(7)).resolves.toEqual([{ id: 1 }, { id: 2 }]);
		expect(mockFrom).toHaveBeenCalledWith("humor_flavor_steps");
		expect(mockEq).toHaveBeenCalledWith("humor_flavor_id", 7);
		expect(mockOrder).toHaveBeenCalledWith("order_by");
	});

	it("throws Supabase error when list query fails", async () => {
		mockOrder.mockResolvedValueOnce({
			data: null,
			error: { message: "list failed" },
		});

		await expect(getHumorFlavorSteps(7)).rejects.toMatchObject({ message: "list failed" });
	});

	it("throws when steps list is empty", async () => {
		mockOrder.mockResolvedValueOnce({
			data: [],
			error: null,
		});

		await expect(getHumorFlavorSteps(8)).rejects.toThrow(
			"Humor flavor steps not found with humorFlavorId 8",
		);
	});
});

describe("getHumorFlavorStepById", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockEqChain);
	});

	it("returns step data when id exists", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: { id: 11 },
			error: null,
		});

		await expect(getHumorFlavorStepById(11)).resolves.toEqual({ id: 11 });
		expect(mockEq).toHaveBeenCalledWith("id", 11);
	});

	it("throws Supabase error when id query fails", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: null,
			error: { message: "single failed" },
		});

		await expect(getHumorFlavorStepById(12)).rejects.toMatchObject({ message: "single failed" });
	});

	it("throws when step is not found by id", async () => {
		mockMaybeSingle.mockResolvedValueOnce({
			data: null,
			error: null,
		});

		await expect(getHumorFlavorStepById(99)).rejects.toThrow(
			"Humor flavor step not found with id 99",
		);
	});
});
