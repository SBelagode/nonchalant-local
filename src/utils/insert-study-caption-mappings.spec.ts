import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSetSession = jest.fn();
const mockFrom = jest.fn(() => mockInsertChain);
const mockInsert = jest.fn(() => mockSelectChain);
const mockSelect = jest.fn();
const mockGetUserByJwt = jest.fn();

const mockInsertChain = {
	insert: (...args: unknown[]) => mockInsert(...args),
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

import {
	insertStudyCaptionMappings,
	insertStudyCaptionMappingsForContext,
} from "./insert-study-caption-mappings";

describe("insertStudyCaptionMappings", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockSetSession.mockResolvedValue(undefined);
		mockFrom.mockReturnValue(mockInsertChain);
		mockInsert.mockReturnValue(mockSelectChain);
		mockSelect.mockResolvedValue({ data: [{ id: "row-1" }], error: null });
		mockGetUserByJwt.mockResolvedValue({ id: "user-1" });
	});

	it("returns empty array when captionIds is empty", async () => {
		const result = await insertStudyCaptionMappings("jwt-token", 10, []);

		expect(result).toEqual([]);
		expect(mockSetSession).not.toHaveBeenCalled();
		expect(mockFrom).not.toHaveBeenCalled();
	});

	it("inserts mappings and returns saved rows", async () => {
		const result = await insertStudyCaptionMappings("jwt-token", 10, ["c1", "c2"]);

		expect(mockSetSession).toHaveBeenCalledWith({
			access_token: "jwt-token",
			refresh_token: "",
		});
		expect(mockFrom).toHaveBeenCalledWith("study_caption_mappings");
		expect(mockInsert).toHaveBeenCalledWith([
			{
				study_id: 10,
				caption_id: "c1",
				created_by_user_id: "user-1",
				modified_by_user_id: "user-1",
			},
			{
				study_id: 10,
				caption_id: "c2",
				created_by_user_id: "user-1",
				modified_by_user_id: "user-1",
			},
		]);
		expect(result).toEqual([{ id: "row-1" }]);
	});

	it("inserts machine-attributed study mappings with a request context", async () => {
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

		await insertStudyCaptionMappingsForContext(context, 10, ["c1"]);

		expect(mockSetSession).not.toHaveBeenCalled();
		expect(mockInsert).toHaveBeenCalledWith([
			{
				study_id: 10,
				caption_id: "c1",
				created_by_user_id: null,
				modified_by_user_id: null,
				created_by_client_id: "ncl_machine",
				modified_by_client_id: "ncl_machine",
			},
		]);
	});

	it("throws when insert query fails", async () => {
		mockSelect.mockResolvedValueOnce({
			data: null,
			error: { message: "insert failed" },
		});

		await expect(insertStudyCaptionMappings("jwt-token", 10, ["c1"])).rejects.toMatchObject({
			message: "insert failed",
		});
	});
});
