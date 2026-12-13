import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type ReturnedCaptionRequest = {
	profile_id: string;
	image_id: string;
	created_by_user_id?: string;
	modified_by_user_id?: string;
};

type InsertResult = {
	data: ReturnedCaptionRequest | null;
	error: { message: string; details?: string; hint?: string; code?: string } | null;
};

const mockSetSession =
	jest.fn<
		(params: {
			access_token: string;
			refresh_token: string;
		}) => Promise<void>
	>();

const mockGetUserByJwt = jest.fn<(jwt: string) => Promise<{ id: string }>>();
jest.mock("./get-user", () => ({
	getUserByJwt: mockGetUserByJwt,
}));

const mockFrom = jest.fn<(table: string) => typeof mockChain>(() => mockChain);
const mockInsert = jest.fn<(data: ReturnedCaptionRequest) => typeof mockChain>(() => mockChain);
const mockSelect = jest.fn<() => typeof mockChain>(() => mockChain);
const mockSingle = jest.fn<() => Promise<InsertResult>>(async () => ({ data: null, error: null }));

const mockChain = {
	insert: mockInsert,
	select: mockSelect,
	single: mockSingle,
};

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({
		from: mockFrom,
		auth: {
			setSession: mockSetSession,
		},
	})),
}));

import { insertCaptionRequest, insertCaptionRequestForContext } from "./insert-caption-request";

describe("insertCaptionRequest", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockFrom.mockReturnValue(mockChain);
		mockInsert.mockReturnValue(mockChain);
		mockSelect.mockReturnValue(mockChain);
		mockSetSession.mockResolvedValue(undefined);
	});

	it("should insert caption request successfully", async () => {
		const jwt = "fake-jwt-token";
		const imageId = "img-123";
		const userId = "485003";

		mockGetUserByJwt.mockResolvedValueOnce({ id: userId });

		const expectedResponse: ReturnedCaptionRequest = {
			profile_id: userId,
			image_id: imageId,
			created_by_user_id: userId,
			modified_by_user_id: userId,
		};

		mockSingle.mockResolvedValueOnce({ data: expectedResponse, error: null });

		const result = await insertCaptionRequest(jwt, imageId);

		expect(mockGetUserByJwt).toHaveBeenCalledWith(jwt);
		expect(mockSetSession).toHaveBeenCalledWith({
			access_token: jwt,
			refresh_token: "",
		});
		expect(mockInsert).toHaveBeenCalledWith(expectedResponse);
		expect(result).toEqual(expectedResponse);
	});

	it("inserts a machine-attributed caption request with a request context", async () => {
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
		const expected = {
			profile_id: null,
			image_id: "img-123",
			created_by_user_id: null,
			modified_by_user_id: null,
			created_by_client_id: "ncl_machine",
			modified_by_client_id: "ncl_machine",
		};
		mockSingle.mockResolvedValueOnce({ data: expected as never, error: null });

		const result = await insertCaptionRequestForContext(context, "img-123");

		expect(mockSetSession).not.toHaveBeenCalled();
		expect(mockInsert).toHaveBeenCalledWith(expected);
		expect(result).toEqual(expected);
	});

	it("should throw error if getUserByJwt fails", async () => {
		mockGetUserByJwt.mockRejectedValueOnce(new Error("Invalid JWT"));

		expect(insertCaptionRequest("bad-jwt", "img-123")).rejects.toThrow("Invalid JWT");
	});

	it("should throw error if insert fails", async () => {
		mockGetUserByJwt.mockResolvedValueOnce({ id: "user-456" });
		mockSingle.mockResolvedValueOnce({
			data: null,
			error: { message: "Insert failed", code: "500" },
		});

		expect(insertCaptionRequest("jwt", "img-123")).rejects.toMatchObject({
			message: "Insert failed",
		});
	});
});
