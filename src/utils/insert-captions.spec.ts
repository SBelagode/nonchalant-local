import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSetSession = jest.fn();
const mockFrom = jest.fn(() => mockInsertChain);
const mockInsert = jest.fn(() => mockSelectChain);
const mockSelect = jest.fn();
const mockGetUserByJwt = jest.fn();

const mockInsertChain = {
	insert: mockInsert,
};

const mockSelectChain = {
	select: (...args: unknown[]) => mockSelect(...args),
};

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({
		auth: {
			setSession: (...args: unknown[]) => mockSetSession(...args),
		},
		from: (...args: unknown[]) => mockFrom(...args),
	})),
}));

jest.mock("~/utils/get-user", () => ({
	getUserByJwt: (...args: unknown[]) => mockGetUserByJwt(...args),
}));

import { insertCaptions, insertCaptionsForContext } from "./insert-captions";

describe("insertCaptions", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockSetSession.mockResolvedValue(undefined);
		mockFrom.mockReturnValue(mockInsertChain);
		mockInsert.mockReturnValue(mockSelectChain);
		mockSelect.mockResolvedValue({ data: [{ id: "caption-1" }], error: null });
		mockGetUserByJwt.mockResolvedValue({ id: "user-1" });
	});

	it("inserts captions with default is_public=false", async () => {
		const result = await insertCaptions("jwt-token", ["cap1", "cap2"], "img-1", 12, 34, 56);

		expect(mockGetUserByJwt).toHaveBeenCalledWith("jwt-token");
		expect(mockSetSession).toHaveBeenCalledWith({
			access_token: "jwt-token",
			refresh_token: "",
		});
		expect(mockFrom).toHaveBeenCalledWith("captions");
		expect(mockInsert).toHaveBeenCalledWith([
			{
				image_id: "img-1",
				content: "cap1",
				is_public: false,
				profile_id: "user-1",
				humor_flavor_id: 12,
				caption_request_id: 34,
				llm_prompt_chain_id: 56,
				created_by_user_id: "user-1",
				modified_by_user_id: "user-1",
			},
			{
				image_id: "img-1",
				content: "cap2",
				is_public: false,
				profile_id: "user-1",
				humor_flavor_id: 12,
				caption_request_id: 34,
				llm_prompt_chain_id: 56,
				created_by_user_id: "user-1",
				modified_by_user_id: "user-1",
			},
		]);
		expect(result).toEqual([{ id: "caption-1" }]);
	});

	it("inserts machine-attributed captions with a request context", async () => {
		const context = {
			type: "machine" as const,
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: {
				from: mockFrom,
			},
		};

		await insertCaptionsForContext(context, ["cap"], "img-1", 12, 34, 56, true);

		expect(mockSetSession).not.toHaveBeenCalled();
		expect(mockInsert).toHaveBeenCalledWith([
			{
				image_id: "img-1",
				content: "cap",
				is_public: true,
				profile_id: null,
				humor_flavor_id: 12,
				caption_request_id: 34,
				llm_prompt_chain_id: 56,
				created_by_user_id: null,
				modified_by_user_id: null,
				created_by_client_id: "ncl_machine",
				modified_by_client_id: "ncl_machine",
			},
		]);
	});

	it("throws formatted error string when insert fails", async () => {
		mockSelect.mockResolvedValueOnce({ data: null, error: "Insert failed" });

		await expect(insertCaptions("jwt-token", ["cap"], "img-1", 1, 2, 3, true)).rejects.toBe(
			"Error inserting captions: Insert failed",
		);
	});
});
