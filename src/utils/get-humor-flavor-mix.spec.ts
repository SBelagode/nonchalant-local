import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Row = { id: number; name: string };
type Result<T> = {
	data: T | null;
	error: { message: string; details?: string; hint?: string; code?: string } | null;
};

const mockSelect: jest.MockedFunction<() => Promise<Result<Row[]>>> = jest.fn();
const mockChain = { select: mockSelect };
const mockFrom = jest.fn(() => mockChain);

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({ from: mockFrom })),
}));

import { getHumorFlavorMix } from "./get-humor-flavor-mix";

describe("getHumorFlavorMix", () => {
	beforeEach(() => {
		jest.resetAllMocks();
		mockFrom.mockReturnValue(mockChain);
	});

	it("returns rows when found", async () => {
		const rows: Row[] = [
			{ id: 1, name: "Dry" },
			{ id: 2, name: "Absurd" },
		];
		mockSelect.mockResolvedValueOnce({ data: rows, error: null });

		const result = await getHumorFlavorMix();

		expect(result).toEqual(rows);
	});

	it("throws error if Supabase returns an error", async () => {
		const err = { message: "boom", details: "x", hint: "y", code: "z" };
		mockSelect.mockResolvedValueOnce({ data: null, error: err });

		let caught;
		try {
			await getHumorFlavorMix();
		} catch (e) {
			caught = e;
		}

		expect(caught).toMatchObject(err);
	});

	it("throws error if data is null", async () => {
		mockSelect.mockResolvedValueOnce({ data: null, error: null });

		let caught;
		try {
			await getHumorFlavorMix();
		} catch (e) {
			caught = e;
		}

		expect(caught.message).toBe("Humor Flavor Mix is null");
	});
});
