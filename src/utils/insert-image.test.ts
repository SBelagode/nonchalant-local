// src/utils/insert-image.test.ts

import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const createClientMock = jest.fn();
const fromMock = jest.fn();
const insertMock = jest.fn();

jest.mock("@supabase/supabase-js", () => ({
	createClient: createClientMock,
}));

beforeEach(() => {
	jest.clearAllMocks();
	process.env.BASE_DOMAIN = "almostcrackd.ai";
	process.env.SUPABASE_URL = "https://example.supabase.co";
	process.env.SUPABASE_ANON_KEY = "example-anon-key";
	createClientMock.mockReturnValue({ from: fromMock });
	fromMock.mockReturnValue({ insert: insertMock });
	insertMock.mockResolvedValue({ error: null });
});

describe("insertImage – success", () => {
	it("inserts and returns the expected response", async () => {
		// Arrange
		const jwt = "JWT";
		const imageId = "img-1";
		const key = "k/1.png";
		const userId = "user-1";
		const isCommonUse = false;
		const expected = {
			id: imageId,
			url: `https://images.${process.env.BASE_DOMAIN}/${key}`,
			profile_id: userId,
			created_by_client_id: null,
			modified_by_client_id: null,
			is_common_use: false,
			is_public: false,
			created_by_user_id: userId,
			modified_by_user_id: userId,
		};

		const { insertImage } = await import("./insert-image");

		// Act
		const result = await insertImage(jwt, imageId, key, userId, isCommonUse);

		// Assert
		expect(createClientMock).toHaveBeenCalledWith(
			process.env.SUPABASE_URL,
			process.env.SUPABASE_ANON_KEY,
			{
				global: {
					headers: {
						Authorization: `Bearer ${jwt}`,
					},
				},
			},
		);
		expect(fromMock).toHaveBeenCalledWith("images");
		expect(insertMock).toHaveBeenCalledWith(expected);
		expect(result).toEqual(expected);
	});

	it("throws when Supabase insert returns an error", async () => {
		insertMock.mockResolvedValueOnce({ error: { message: "Insert failed" } });
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);

		const { insertImage } = await import("./insert-image");

		await expect(insertImage("JWT", "img-1", "k/1.png", "user-1", false)).rejects.toMatchObject({
			message: "Insert failed",
		});
		consoleError.mockRestore();
	});

	it("inserts a machine-attributed image using a request context", async () => {
		const contextSupabase = { from: fromMock };
		const context = {
			type: "machine" as const,
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write"],
			supabase: contextSupabase,
		};
		const expected = {
			id: "img-machine",
			url: `https://images.${process.env.BASE_DOMAIN}/ncl_machine/img-machine.png`,
			profile_id: null,
			created_by_user_id: null,
			modified_by_user_id: null,
			created_by_client_id: "ncl_machine",
			modified_by_client_id: "ncl_machine",
			is_common_use: true,
			is_public: true,
		};

		const { insertImageForContext } = await import("./insert-image");
		const result = await insertImageForContext(
			context,
			"img-machine",
			"ncl_machine/img-machine.png",
			true,
		);

		expect(createClientMock).not.toHaveBeenCalled();
		expect(fromMock).toHaveBeenCalledWith("images");
		expect(insertMock).toHaveBeenCalledWith(expected);
		expect(result).toEqual(expected);
	});
});
