import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockCreateClient = jest.fn();
const mockReadBody = jest.fn();
const mockSetHeader = jest.fn();
const mockVerifyClientSecret = jest.fn();
const mockIssueMachineToken = jest.fn();
const mockCreateError = jest.fn(
	(input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
		Object.assign(new Error(input.message ?? input.statusMessage ?? "Error"), input),
);

jest.mock("@supabase/supabase-js", () => ({
	createClient: (...args: unknown[]) => mockCreateClient(...args),
}));

jest.mock("h3", () => ({
	createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
	readBody: (...args: unknown[]) => mockReadBody(...args),
	setHeader: (...args: unknown[]) => mockSetHeader(...args),
}));

jest.mock("~/utils/client-secret", () => ({
	verifyClientSecret: (...args: unknown[]) => mockVerifyClientSecret(...args),
}));

jest.mock("~/utils/machine-token", () => ({
	issueMachineToken: (...args: unknown[]) => mockIssueMachineToken(...args),
}));

(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
	handler: unknown,
) => handler;

type AuthClientOverrides = Partial<{
	id: number;
	client_id: string;
	client_secret_hash: string | null;
}>;

function authClient(overrides: AuthClientOverrides = {}) {
	return {
		id: 42,
		client_id: "ncl_machine",
		client_secret_hash: "stored-secret-hash",
		...overrides,
	};
}

function buildSupabaseMock(clientData: ReturnType<typeof authClient> | null, lookupError = null) {
	const maybeSingle = jest.fn(async () => ({ data: clientData, error: lookupError }));
	const lookupEq = jest.fn(() => ({ maybeSingle }));
	const select = jest.fn(() => ({ eq: lookupEq }));
	const from = jest.fn(() => ({ select }));

	return {
		supabase: { from },
		maybeSingle,
		lookupEq,
		select,
	};
}

async function loadHandler() {
	const { default: handler } = await import("../routes/auth/token.post");
	return handler as (event: unknown) => Promise<unknown>;
}

describe("POST /auth/token", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.SUPABASE_URL = "https://test.supabase.co";
		process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
		mockReadBody.mockResolvedValue({
			grant_type: "client_credentials",
			client_id: "ncl_machine",
			client_secret: "plaintext-secret",
		});
		mockVerifyClientSecret.mockResolvedValue(true);
		mockIssueMachineToken.mockReturnValue({
			accessToken: "opaque-machine-token",
			tokenType: "Bearer",
			expiresIn: 600,
			scope: "captions:write images:write",
			subjectType: "client",
		});
	});

	it("exchanges valid client credentials for a short-lived token", async () => {
		const database = buildSupabaseMock(authClient());
		mockCreateClient.mockReturnValue(database.supabase);
		const event = {};

		const handler = await loadHandler();
		await expect(handler(event)).resolves.toEqual({
			access_token: "opaque-machine-token",
			token_type: "Bearer",
			expires_in: 600,
			scope: "captions:write images:write",
			subject_type: "client",
		});

		expect(mockSetHeader).toHaveBeenCalledWith(event, "Cache-Control", "no-store");
		expect(mockSetHeader).toHaveBeenCalledWith(event, "Pragma", "no-cache");
		expect(mockCreateClient).toHaveBeenCalledWith("https://test.supabase.co", "service-role-key", {
			auth: {
				autoRefreshToken: false,
				persistSession: false,
			},
		});
		expect(database.supabase.from).toHaveBeenCalledWith("auth_clients");
		expect(mockVerifyClientSecret).toHaveBeenCalledWith("plaintext-secret", "stored-secret-hash");
		expect(mockIssueMachineToken).toHaveBeenCalledWith(database.supabase, {
			authClientRowId: 42,
			clientId: "ncl_machine",
		});
	});

	it("uses fixed machine permissions rather than database scopes", async () => {
		const database = buildSupabaseMock(authClient());
		mockCreateClient.mockReturnValue(database.supabase);
		mockReadBody.mockResolvedValue({
			grant_type: "client_credentials",
			client_id: "ncl_machine",
			client_secret: "plaintext-secret",
			scope: "admin:write",
		});

		const handler = await loadHandler();
		await expect(handler({})).resolves.toMatchObject({
			scope: "captions:write images:write",
		});

		expect(mockIssueMachineToken).toHaveBeenCalledWith(database.supabase, {
			authClientRowId: 42,
			clientId: "ncl_machine",
		});
	});

	it.each([
		["unknown", null, true],
		["wrong secret", authClient(), false],
		["public", authClient({ client_secret_hash: null }), true],
	])("rejects an %s client with a generic error", async (_label, client, secretIsValid) => {
		const database = buildSupabaseMock(client);
		mockCreateClient.mockReturnValue(database.supabase);
		mockVerifyClientSecret.mockResolvedValue(secretIsValid);

		const handler = await loadHandler();
		await expect(handler({})).rejects.toMatchObject({
			statusCode: 401,
			data: {
				error: "invalid_client",
				error_description: "Invalid client credentials",
			},
		});
		expect(mockIssueMachineToken).not.toHaveBeenCalled();
	});

	it("rejects missing fields and unsupported grant types before querying the database", async () => {
		const handler = await loadHandler();

		mockReadBody.mockResolvedValue({
			grant_type: "password",
			client_id: "ncl_machine",
			client_secret: "plaintext-secret",
		});
		await expect(handler({})).rejects.toMatchObject({
			statusCode: 400,
			data: { error: "unsupported_grant_type" },
		});

		mockReadBody.mockResolvedValue({
			grant_type: "client_credentials",
			client_id: "",
			client_secret: "plaintext-secret",
		});
		await expect(handler({})).rejects.toMatchObject({
			statusCode: 400,
			data: { error: "invalid_request" },
		});

		expect(mockCreateClient).not.toHaveBeenCalled();
	});

	it("returns a server error when the credential lookup fails", async () => {
		const database = buildSupabaseMock(null, { message: "database unavailable" });
		mockCreateClient.mockReturnValue(database.supabase);
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);

		const handler = await loadHandler();
		await expect(handler({})).rejects.toMatchObject({
			statusCode: 500,
			data: { error: "server_error" },
		});

		consoleError.mockRestore();
	});

	it("returns a server error when the token service is not configured", async () => {
		process.env.SUPABASE_SERVICE_ROLE_KEY = "";

		const handler = await loadHandler();
		await expect(handler({})).rejects.toMatchObject({
			statusCode: 500,
			data: { error: "server_error" },
		});
		expect(mockCreateClient).not.toHaveBeenCalled();
	});

	it("returns a server error when token issuing fails", async () => {
		const database = buildSupabaseMock(authClient());
		mockCreateClient.mockReturnValue(database.supabase);
		mockIssueMachineToken.mockImplementation(() => {
			throw new Error("insert failed");
		});
		const consoleError = jest.spyOn(console, "error").mockImplementation(() => undefined);

		const handler = await loadHandler();
		await expect(handler({})).rejects.toMatchObject({
			statusCode: 500,
			data: { error: "server_error" },
		});

		consoleError.mockRestore();
	});
});
