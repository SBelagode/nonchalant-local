import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);
const mockGetRequestHeader = jest.fn();
const mockGetUserByJwt = jest.fn();
const mockVerifyMachineToken = jest.fn();

class MockMachineTokenError extends Error {
	statusCode: number;
	code: "invalid_token" | "server_error";

	constructor(statusCode: number, code: "invalid_token" | "server_error", message: string) {
		super(message);
		this.statusCode = statusCode;
		this.code = code;
	}
}

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
	getRequestHeader: (...args: unknown[]) => mockGetRequestHeader(...args),
}));

jest.mock("~/utils/get-user", () => ({
	getUserByJwt: (...args: unknown[]) => mockGetUserByJwt(...args),
}));

jest.mock("~/utils/machine-token", () => ({
	MachineTokenError: MockMachineTokenError,
	verifyMachineToken: (...args: unknown[]) => mockVerifyMachineToken(...args),
}));

import { authenticateRequest, extractBearerToken, requireScope } from "./authenticate-request";

describe("extractBearerToken", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("extracts bearer tokens case-insensitively", () => {
		expect(extractBearerToken("Bearer token-1")).toBe("token-1");
		expect(extractBearerToken("bearer token-2")).toBe("token-2");
	});

	it("rejects missing and malformed authorization headers", () => {
		expect(() => extractBearerToken(undefined)).toThrow("Missing authorization header");
		expect(() => extractBearerToken("token-without-scheme")).toThrow(
			"Invalid authorization header",
		);
		expect(() => extractBearerToken("Bearer   ")).toThrow("Invalid authorization header");
	});
});

describe("authenticateRequest", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockGetRequestHeader.mockReturnValue("Bearer request-token");
	});

	it("returns a machine principal when the bearer token is a valid machine token", async () => {
		mockVerifyMachineToken.mockResolvedValue({
			authClientRowId: 12,
			clientId: "ncl_machine",
			scopes: ["captions:write", "images:write"],
		});

		await expect(authenticateRequest({} as never)).resolves.toEqual({
			type: "machine",
			authClientRowId: 12,
			clientId: "ncl_machine",
			scopes: ["captions:write", "images:write"],
			token: "request-token",
		});
		expect(mockGetRequestHeader).toHaveBeenCalledWith({}, "authorization");
		expect(mockVerifyMachineToken).toHaveBeenCalledWith("request-token");
		expect(mockGetUserByJwt).not.toHaveBeenCalled();
	});

	it("falls back to Supabase user JWT validation", async () => {
		mockVerifyMachineToken.mockResolvedValue(null);
		mockGetUserByJwt.mockResolvedValue({ id: "user-1" });

		await expect(authenticateRequest({} as never)).resolves.toEqual({
			type: "user",
			userId: "user-1",
			token: "request-token",
		});
		expect(mockGetUserByJwt).toHaveBeenCalledWith("request-token");
	});

	it("throws 401 when neither machine nor user validation succeeds", async () => {
		mockVerifyMachineToken.mockResolvedValue(null);
		mockGetUserByJwt.mockRejectedValue(new Error("not a user token"));

		await expect(authenticateRequest({} as never)).rejects.toMatchObject({
			statusCode: 401,
			statusMessage: "Unauthorized",
			message: "Invalid authorization token",
		});
	});

	it("surfaces invalid machine token errors before user JWT fallback", async () => {
		mockVerifyMachineToken.mockRejectedValue(
			new MockMachineTokenError(401, "invalid_token", "Access token has expired"),
		);

		await expect(authenticateRequest({} as never)).rejects.toMatchObject({
			statusCode: 401,
			statusMessage: "Unauthorized",
			message: "Access token has expired",
			data: {
				error: "invalid_token",
				error_description: "Access token has expired",
			},
		});
		expect(mockGetUserByJwt).not.toHaveBeenCalled();
	});
});

describe("requireScope", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("allows user principals without machine scopes", () => {
		expect(() =>
			requireScope({ type: "user", userId: "user-1", token: "jwt" }, "images:write"),
		).not.toThrow();
	});

	it("allows machine principals with the requested scope", () => {
		expect(() =>
			requireScope(
				{
					type: "machine",
					authClientRowId: 1,
					clientId: "ncl_machine",
					token: "jwt",
					scopes: ["images:write"],
				},
				"images:write",
			),
		).not.toThrow();
	});

	it("throws 403 for machine principals missing the requested scope", () => {
		expect(() =>
			requireScope(
				{
					type: "machine",
					authClientRowId: 1,
					clientId: "ncl_machine",
					token: "jwt",
					scopes: ["captions:write"],
				},
				"images:write",
			),
		).toThrow("Missing required scope: images:write");
	});
});
