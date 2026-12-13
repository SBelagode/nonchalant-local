import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createClient } from "@supabase/supabase-js";

type Row = { id: string; image: string };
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

import { getImage, getImageForContext } from "./get-image";

describe("getImage", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockEq.mockReturnValue(mockChain);
	});

	it("returns data when found without jwt header", async () => {
		const row: Row = { id: "imageId1", image: "test-image-url.com" };
		mockMaybeSingle.mockResolvedValueOnce({ data: row, error: null });

		const result = await getImage("imageId1");

		expect(createClient).toHaveBeenCalledWith(
			process.env.SUPABASE_URL,
			process.env.SUPABASE_ANON_KEY,
			{ global: undefined },
		);
		expect(result).toEqual(row);
	});

	it("adds authorization header when jwt is provided", async () => {
		const row: Row = { id: "imageIdWithJwt", image: "https://example.com/image.jpg" };
		mockMaybeSingle.mockResolvedValueOnce({ data: row, error: null });

		await getImage("imageIdWithJwt", "jwt-token");

		expect(createClient).toHaveBeenCalledWith(
			process.env.SUPABASE_URL,
			process.env.SUPABASE_ANON_KEY,
			{
				global: {
					headers: {
						Authorization: "Bearer jwt-token",
					},
				},
			},
		);
	});

	it("uses the Supabase client from a request context when provided", async () => {
		const row: Row = { id: "imageIdFromContext", image: "https://example.com/context.jpg" };
		const contextMaybeSingle = jest.fn<() => Promise<Result<Row>>>().mockResolvedValueOnce({
			data: row,
			error: null,
		});
		const contextChain = {
			select: jest.fn(() => contextChain),
			eq: jest.fn(() => contextChain),
			maybeSingle: contextMaybeSingle,
		};
		const context = {
			type: "machine" as const,
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write"],
			supabase: {
				from: jest.fn(() => contextChain),
			},
		};

		await expect(getImageForContext("imageIdFromContext", context)).resolves.toEqual(row);

		expect(createClient).not.toHaveBeenCalled();
		expect(context.supabase.from).toHaveBeenCalledWith("images");
		expect(contextChain.eq).toHaveBeenCalledWith("id", "imageIdFromContext");
	});

	it("throws error if Supabase returns an error", async () => {
		const err = { message: "message", details: "details", hint: "hint", code: "code" };
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: err });

		let caught: unknown;
		try {
			await getImage("imageId2");
		} catch (error) {
			caught = error;
		}

		expect(caught).toMatchObject(err);
	});

	it("throws error if row is not found", async () => {
		mockMaybeSingle.mockResolvedValueOnce({ data: null, error: null });

		let caught: unknown;
		try {
			await getImage("imageId3");
		} catch (error) {
			caught = error;
		}

		expect((caught as Error).message).toBe("Image not found with imageId imageId3");
	});
});
