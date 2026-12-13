import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type QueryResult<T> = {
	data: T | null;
	error: { message: string } | null;
};

const mockFrom = jest.fn(() => mockChain);
const mockSelect = jest.fn(() => mockChain);
const mockEq = jest.fn(() => mockChain);
const mockSingle: jest.MockedFunction<() => Promise<QueryResult<{ id: number; slug: string }>>> =
	jest.fn();

const mockChain = {
	select: mockSelect,
	eq: mockEq,
	single: mockSingle,
};

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({ from: mockFrom })),
}));

import {
	getHumorFlavorStepTypeById,
	getHumorFlavorStepTypeFromSlug,
} from "./get-humor-flavor-step-type";

describe("getHumorFlavorStepTypeFromSlug", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns data when slug exists", async () => {
		mockSingle.mockResolvedValueOnce({
			data: { id: 1, slug: "image-description" },
			error: null,
		});

		await expect(getHumorFlavorStepTypeFromSlug("image-description")).resolves.toEqual({
			id: 1,
			slug: "image-description",
		});
	});

	it("throws Supabase error when query fails", async () => {
		mockSingle.mockResolvedValueOnce({
			data: null,
			error: { message: "query failed" },
		});

		await expect(getHumorFlavorStepTypeFromSlug("bad")).rejects.toMatchObject({
			message: "query failed",
		});
	});

	it("throws when data is null", async () => {
		mockSingle.mockResolvedValueOnce({
			data: null,
			error: null,
		});

		await expect(getHumorFlavorStepTypeFromSlug("missing")).rejects.toThrow(
			"Humor flavor step type not found with slug missing",
		);
	});
});

describe("getHumorFlavorStepTypeById", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns data when id exists", async () => {
		mockSingle.mockResolvedValueOnce({
			data: { id: 2, slug: "celebrity-recognition" },
			error: null,
		});

		await expect(getHumorFlavorStepTypeById(2)).resolves.toEqual({
			id: 2,
			slug: "celebrity-recognition",
		});
	});

	it("throws Supabase error when id query fails", async () => {
		mockSingle.mockResolvedValueOnce({
			data: null,
			error: { message: "query failed by id" },
		});

		await expect(getHumorFlavorStepTypeById(2)).rejects.toMatchObject({
			message: "query failed by id",
		});
	});

	it("throws when id data is null", async () => {
		mockSingle.mockResolvedValueOnce({
			data: null,
			error: null,
		});

		await expect(getHumorFlavorStepTypeById(99)).rejects.toThrow(
			"Humor flavor step type not found with id 99",
		);
	});
});
