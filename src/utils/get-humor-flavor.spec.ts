import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Row = { id: number; name: string };
type Result<T> = {
	data: T | null;
	error: { message: string; details?: string; hint?: string; code?: string } | null;
};

const mockFrom = jest.fn(() => mockChain);
const mockSelect = jest.fn(() => mockChain);
const mockEq = jest.fn(() => mockChain);
const mockMaybeSingle: jest.MockedFunction<() => Promise<Result<Row>>> = jest.fn();

const mockChain = { select: mockSelect, eq: mockEq, maybeSingle: mockMaybeSingle };

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({ from: mockFrom })),
}));

import { getHumorFlavor } from "./get-humor-flavor";

describe("getHumorFlavor", () => {
	beforeEach(() => {
		jest.resetAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns data when found", async () => {
		const row: Row = { id: 1, name: "Dry" };
		mockMaybeSingle.mockResolvedValueOnce({ data: row, error: null });

		const result = await getHumorFlavor(1);

		expect(result).toEqual(row);
	});

	it("throws error if Supabase returns an error", async () => {
		const err = { message: "message", details: "details", hint: "hint", code: "code" };
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: err });

		let caught;
		try {
			await getHumorFlavor(42);
		} catch (e) {
			caught = e;
		}

		expect(caught).toMatchObject(err);
	});

	it("throws error if row is not found", async () => {
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

		let caught;
		try {
			await getHumorFlavor(999);
		} catch (e) {
			caught = e;
		}

		expect(caught.message).toBe("Humor flavor not found with humorFlavorId 999");
	});
});
