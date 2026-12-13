import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockGetUser = jest.fn();
const mockStripBearer = jest.fn();

jest.mock("@supabase/supabase-js", () => ({
	__esModule: true,
	createClient: jest.fn(() => ({
		auth: {
			getUser: (...args: unknown[]) => mockGetUser(...args),
		},
	})),
}));

jest.mock("~/utils/strip-bearer", () => ({
	stripBearer: (...args: unknown[]) => mockStripBearer(...args),
}));

import { getUserByJwt, getUserUsingAuthorizationHeader } from "./get-user";

describe("getUserUsingAuthorizationHeader", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("extracts jwt and returns user", async () => {
		const user = { id: "user-1", email: "user@example.com" };
		mockStripBearer.mockResolvedValue("jwt-token");
		mockGetUser.mockResolvedValue({
			data: { user },
			error: null,
		});

		await expect(getUserUsingAuthorizationHeader("Bearer jwt-token")).resolves.toEqual(user);
		expect(mockStripBearer).toHaveBeenCalledWith("Bearer jwt-token");
		expect(mockGetUser).toHaveBeenCalledWith("jwt-token");
	});
});

describe("getUserByJwt", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("throws when response data is missing", async () => {
		mockGetUser.mockResolvedValue({
			data: null,
			error: null,
		});

		await expect(getUserByJwt("jwt")).rejects.toThrow("Data on response not found");
	});

	it("throws when user is missing", async () => {
		mockGetUser.mockResolvedValue({
			data: { user: null },
			error: null,
		});

		await expect(getUserByJwt("jwt")).rejects.toThrow("User not found");
	});

	it("returns user when available", async () => {
		const user = { id: "user-2" };
		mockGetUser.mockResolvedValue({
			data: { user },
			error: null,
		});

		await expect(getUserByJwt("jwt")).resolves.toEqual(user);
	});
});
