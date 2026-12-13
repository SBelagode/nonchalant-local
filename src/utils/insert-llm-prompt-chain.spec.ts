import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSetSession = jest.fn();
const mockFrom = jest.fn(() => mockInsertChain);
const mockInsert = jest.fn(() => mockSelectChain);
const mockSelect = jest.fn(() => mockSingleChain);
const mockSingle = jest.fn();
const mockGetUserByJwt = jest.fn();

const mockInsertChain = {
	insert: (...args: unknown[]) => mockInsert(...args),
};

const mockSelectChain = {
	select: (...args: unknown[]) => mockSelect(...args),
};

const mockSingleChain = {
	single: (...args: unknown[]) => mockSingle(...args),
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

import { insertLlmPromptChain, insertLlmPromptChainForContext } from "./insert-llm-prompt-chain";

describe("insertLlmPromptChain", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockSetSession.mockResolvedValue(undefined);
		mockFrom.mockReturnValue(mockInsertChain);
		mockInsert.mockReturnValue(mockSelectChain);
		mockSelect.mockReturnValue(mockSingleChain);
		mockSingle.mockResolvedValue({ data: { id: "chain-1" }, error: null });
		mockGetUserByJwt.mockResolvedValue({ id: "user-1" });
	});

	it("sets session and inserts prompt chain row", async () => {
		const result = await insertLlmPromptChain("jwt-token", 42);

		expect(mockSetSession).toHaveBeenCalledWith({
			access_token: "jwt-token",
			refresh_token: "",
		});
		expect(mockFrom).toHaveBeenCalledWith("llm_prompt_chains");
		expect(mockInsert).toHaveBeenCalledWith({
			caption_request_id: 42,
			created_by_user_id: "user-1",
			modified_by_user_id: "user-1",
		});
		expect(mockSelect).toHaveBeenCalledWith("id");
		expect(result).toEqual({ id: "chain-1" });
	});

	it("inserts a machine-attributed prompt chain with a request context", async () => {
		const context = {
			type: "machine" as const,
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["captions:write"],
			supabase: {
				from: (...args: unknown[]) => mockFrom(...args),
			},
		};

		await insertLlmPromptChainForContext(context, 42);

		expect(mockSetSession).not.toHaveBeenCalled();
		expect(mockInsert).toHaveBeenCalledWith({
			caption_request_id: 42,
			created_by_user_id: null,
			modified_by_user_id: null,
			created_by_client_id: "ncl_machine",
			modified_by_client_id: "ncl_machine",
		});
	});

	it("throws when insert query fails", async () => {
		mockSingle.mockResolvedValueOnce({
			data: null,
			error: { message: "insert failed" },
		});

		await expect(insertLlmPromptChain("jwt-token", 42)).rejects.toMatchObject({
			message: "insert failed",
		});
	});
});
