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

import {
	insertLlmModelResponse,
	insertLlmModelResponseForContext,
} from "./insert-llm-model-response";

describe("insertLlmModelResponse", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockSetSession.mockResolvedValue(undefined);
		mockFrom.mockReturnValue(mockInsertChain);
		mockInsert.mockReturnValue(mockSelectChain);
		mockSelect.mockReturnValue(mockSingleChain);
		mockSingle.mockResolvedValue({ data: { id: "resp-1" }, error: null });
		mockGetUserByJwt.mockResolvedValue({ id: "user-1" });
	});

	it("inserts response with optional fields when valid values are provided", async () => {
		const result = await insertLlmModelResponse(
			"jwt-token",
			2,
			3,
			4,
			"system prompt",
			"user prompt",
			5,
			"final response",
			0.7,
			8,
			9,
		);

		expect(mockSetSession).toHaveBeenCalledWith({
			access_token: "jwt-token",
			refresh_token: "",
		});
		expect(mockFrom).toHaveBeenCalledWith("llm_model_responses");
		expect(mockInsert).toHaveBeenCalledWith({
			processing_time_seconds: 2,
			llm_model_id: 3,
			caption_request_id: 4,
			llm_system_prompt: "system prompt",
			llm_user_prompt: "user prompt",
			humor_flavor_id: 5,
			profile_id: "user-1",
			created_by_user_id: "user-1",
			modified_by_user_id: "user-1",
			llm_model_response: "final response",
			llm_temperature: 0.7,
			llm_prompt_chain_id: 8,
			humor_flavor_step_id: 9,
		});
		expect(mockSelect).toHaveBeenCalledWith("id");
		expect(result).toEqual({ id: "resp-1" });
	});

	it("inserts a machine-attributed response with a request context", async () => {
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

		await insertLlmModelResponseForContext(
			context,
			2,
			3,
			4,
			"system prompt",
			"user prompt",
			5,
			"final response",
			0.7,
			8,
			9,
		);

		expect(mockSetSession).not.toHaveBeenCalled();
		expect(mockInsert).toHaveBeenCalledWith({
			processing_time_seconds: 2,
			llm_model_id: 3,
			caption_request_id: 4,
			llm_system_prompt: "system prompt",
			llm_user_prompt: "user prompt",
			humor_flavor_id: 5,
			profile_id: null,
			created_by_user_id: null,
			modified_by_user_id: null,
			created_by_client_id: "ncl_machine",
			modified_by_client_id: "ncl_machine",
			llm_model_response: "final response",
			llm_temperature: 0.7,
			llm_prompt_chain_id: 8,
			humor_flavor_step_id: 9,
		});
	});

	it("omits optional fields when provided values are invalid", async () => {
		await insertLlmModelResponse(
			"jwt-token",
			2,
			3,
			4,
			"system prompt",
			"user prompt",
			5,
			null,
			Number.NaN,
			null,
			undefined,
		);

		expect(mockInsert).toHaveBeenCalledWith({
			processing_time_seconds: 2,
			llm_model_id: 3,
			caption_request_id: 4,
			llm_system_prompt: "system prompt",
			llm_user_prompt: "user prompt",
			humor_flavor_id: 5,
			profile_id: "user-1",
			created_by_user_id: "user-1",
			modified_by_user_id: "user-1",
		});
	});

	it("throws when insert query returns an error", async () => {
		mockSingle.mockResolvedValueOnce({
			data: null,
			error: { message: "Insert failed" },
		});

		await expect(
			insertLlmModelResponse("jwt-token", 2, 3, 4, "system", "user", 5),
		).rejects.toMatchObject({
			message: "Insert failed",
		});
	});
});
