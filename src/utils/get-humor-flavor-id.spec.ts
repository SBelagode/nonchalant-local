import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Row = { id: number; name: string };
type Result<T> = {
	data: T | null;
	error: { message: string; details?: string; hint?: string; code?: string } | null;
};

const mockFrom = jest.fn(() => mockChain);
const mockSelect = jest.fn(() => mockChain);
const mockEq = jest.fn(() => mockChain);
const mockSingle: jest.MockedFunction<() => Promise<Result<Row>>> = jest.fn();

const mockChain = { select: mockSelect, eq: mockEq, single: mockSingle };

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({ from: mockFrom })),
}));

import { getHumorFlavorIdFromSlug } from "./get-humor-flavor-id";

describe("getHumorFlavor", () => {
	beforeEach(() => {
		jest.resetAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns data when found", async () => {
		const row: Row = { id: 1, name: "Dry" };
		mockSingle.mockResolvedValueOnce({ data: row, error: null });

		const result = await getHumorFlavorIdFromSlug("roasts-brainrot-zoo-fun-pop");

		expect(result).toEqual(1);
	});

	it("throws error if Supabase returns an error", async () => {
		const err = { message: "message", details: "details", hint: "hint", code: "code" };
		mockSingle.mockResolvedValueOnce({ data: null, error: err });

		let caught;
		try {
			await getHumorFlavorIdFromSlug("roasts-brainrot-zoo-fun-pop");
		} catch (e) {
			caught = e;
		}

		expect(caught).toMatchObject(err);
	});

	it("throws error if row is not found", async () => {
		mockSingle.mockResolvedValueOnce({ data: null, error: null });

		let caught;
		try {
			await getHumorFlavorIdFromSlug("roasts-brainrot-zoo-fun-pop");
		} catch (e) {
			caught = e;
		}

		expect(caught.message).toBe("Humor flavor not found with slug roasts-brainrot-zoo-fun-pop");
	});
});
