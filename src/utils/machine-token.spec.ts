import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sha256Hex } from "~/utils/client-secret";
import {
	MACHINE_TOKEN_EXPIRES_IN_SECONDS,
	MachineTokenError,
	issueMachineToken,
	verifyMachineToken,
} from "./machine-token";

type SupabaseMock = SupabaseClient & {
	from: jest.Mock;
};

function buildInsertSupabaseMock(insertResult: { error: { message: string } | null }) {
	const insert = jest.fn(async () => insertResult);
	const from = jest.fn(() => ({ insert }));

	return {
		supabase: { from } as unknown as SupabaseMock,
		insert,
		from,
	};
}

function buildVerifySupabaseMock(options: {
	tokenData?: unknown;
	tokenError?: { message: string } | null;
	clientData?: unknown;
	clientError?: { message: string } | null;
}) {
	const maybeSingle = jest.fn(async () => ({
		data: options.tokenData ?? null,
		error: options.tokenError ?? null,
	}));
	const tokenEq = jest.fn(() => ({ maybeSingle }));
	const tokenSelect = jest.fn(() => ({ eq: tokenEq }));

	const single = jest.fn(async () => ({
		data: options.clientData ?? null,
		error: options.clientError ?? null,
	}));
	const clientEq = jest.fn(() => ({ single }));
	const clientSelect = jest.fn(() => ({ eq: clientEq }));

	const from = jest.fn((table: string) => {
		if (table === "auth_tokens") {
			return { select: tokenSelect };
		}
		if (table === "auth_clients") {
			return { select: clientSelect };
		}
		throw new Error(`Unexpected table: ${table}`);
	});

	return {
		supabase: { from } as unknown as SupabaseMock,
		maybeSingle,
		tokenEq,
		tokenSelect,
		single,
		clientEq,
		clientSelect,
		from,
	};
}

describe("machine tokens", () => {
	const originalTokenTtl = process.env.OAUTH_ACCESS_TOKEN_TTL_SECONDS;
	const originalSupabaseUrl = process.env.SUPABASE_URL;

	beforeEach(() => {
		jest.clearAllMocks();
		Reflect.deleteProperty(process.env, "OAUTH_ACCESS_TOKEN_TTL_SECONDS");
	});

	afterEach(() => {
		if (originalTokenTtl == null) {
			Reflect.deleteProperty(process.env, "OAUTH_ACCESS_TOKEN_TTL_SECONDS");
		} else {
			process.env.OAUTH_ACCESS_TOKEN_TTL_SECONDS = originalTokenTtl;
		}

		if (originalSupabaseUrl == null) {
			Reflect.deleteProperty(process.env, "SUPABASE_URL");
		} else {
			process.env.SUPABASE_URL = originalSupabaseUrl;
		}
	});

	it("issues a short-lived opaque token and stores only its hash", async () => {
		const database = buildInsertSupabaseMock({ error: null });

		const issued = await issueMachineToken(database.supabase, {
			authClientRowId: 42,
			clientId: "ncl_machine",
		});

		expect(issued).toMatchObject({
			expiresIn: MACHINE_TOKEN_EXPIRES_IN_SECONDS,
			tokenType: "Bearer",
			scope: "captions:write images:write",
			subjectType: "client",
		});
		expect(issued.accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(database.from).toHaveBeenCalledWith("auth_tokens");
		expect(database.insert).toHaveBeenCalledWith({
			access_token_hash: sha256Hex(issued.accessToken),
			auth_client_id: 42,
			expires_at: expect.any(String),
		});
	});

	it("supports a configured token TTL", async () => {
		process.env.OAUTH_ACCESS_TOKEN_TTL_SECONDS = "120";
		const database = buildInsertSupabaseMock({ error: null });

		await expect(
			issueMachineToken(database.supabase, {
				authClientRowId: 42,
				clientId: "ncl_machine",
			}),
		).resolves.toMatchObject({ expiresIn: 120 });
	});

	it("rejects invalid token issue inputs and storage failures", async () => {
		const database = buildInsertSupabaseMock({ error: null });

		await expect(
			issueMachineToken(database.supabase, {
				authClientRowId: 0,
				clientId: "ncl_machine",
			}),
		).rejects.toThrow("authClientRowId must be a positive integer");
		await expect(
			issueMachineToken(database.supabase, {
				authClientRowId: 1,
				clientId: "   ",
			}),
		).rejects.toThrow("clientId must not be blank");

		process.env.OAUTH_ACCESS_TOKEN_TTL_SECONDS = "not-a-number";
		await expect(
			issueMachineToken(database.supabase, {
				authClientRowId: 1,
				clientId: "ncl_machine",
			}),
		).rejects.toMatchObject({
			statusCode: 500,
			code: "server_error",
			message: "OAUTH_ACCESS_TOKEN_TTL_SECONDS must be a positive integer",
		});

		Reflect.deleteProperty(process.env, "OAUTH_ACCESS_TOKEN_TTL_SECONDS");
		const failingDatabase = buildInsertSupabaseMock({ error: { message: "insert failed" } });
		await expect(
			issueMachineToken(failingDatabase.supabase, {
				authClientRowId: 1,
				clientId: "ncl_machine",
			}),
		).rejects.toThrow("Failed to store access token: insert failed");
	});

	it("verifies an active opaque token and loads the auth client identity", async () => {
		const database = buildVerifySupabaseMock({
			tokenData: {
				id: 7,
				auth_client_id: 42,
				expires_at: new Date(Date.now() + 60_000).toISOString(),
				revoked_at: null,
				created_at: "2026-01-01T00:00:00.000Z",
			},
			clientData: {
				id: 42,
				client_id: "ncl_machine",
			},
		});

		await expect(verifyMachineToken("opaque-token", database.supabase)).resolves.toEqual({
			authClientRowId: 42,
			clientId: "ncl_machine",
			scopes: ["captions:write", "images:write"],
			issuedAt: "2026-01-01T00:00:00.000Z",
			expiresAt: expect.any(String),
			tokenId: 7,
		});
		expect(database.from).toHaveBeenCalledWith("auth_tokens");
		expect(database.tokenEq).toHaveBeenCalledWith("access_token_hash", sha256Hex("opaque-token"));
		expect(database.from).toHaveBeenCalledWith("auth_clients");
		expect(database.clientEq).toHaveBeenCalledWith("id", 42);
	});

	it("returns null for bearer tokens that are not machine tokens", async () => {
		const database = buildVerifySupabaseMock({});

		await expect(verifyMachineToken("user-jwt", database.supabase)).resolves.toBeNull();
		expect(database.single).not.toHaveBeenCalled();
	});

	it("rejects revoked, expired, and malformed machine tokens", async () => {
		const revokedDatabase = buildVerifySupabaseMock({
			tokenData: {
				id: 7,
				auth_client_id: 42,
				expires_at: new Date(Date.now() + 60_000).toISOString(),
				revoked_at: "2026-01-01T00:00:00.000Z",
				created_at: "2026-01-01T00:00:00.000Z",
			},
		});

		await expect(verifyMachineToken("revoked", revokedDatabase.supabase)).rejects.toMatchObject({
			statusCode: 401,
			code: "invalid_token",
			message: "Access token has been revoked",
		});

		const expiredDatabase = buildVerifySupabaseMock({
			tokenData: {
				id: 7,
				auth_client_id: 42,
				expires_at: new Date(Date.now() - 1_000).toISOString(),
				revoked_at: null,
				created_at: "2026-01-01T00:00:00.000Z",
			},
		});

		await expect(verifyMachineToken("expired", expiredDatabase.supabase)).rejects.toThrow(
			"Access token has expired",
		);
		await expect(verifyMachineToken("   ", expiredDatabase.supabase)).rejects.toThrow(
			"token must not be blank",
		);
	});

	it("surfaces token and client lookup failures", async () => {
		const lookupFailure = buildVerifySupabaseMock({
			tokenError: { message: "database unavailable" },
		});
		await expect(verifyMachineToken("token", lookupFailure.supabase)).rejects.toThrow(
			"Token lookup failed: database unavailable",
		);

		const clientFailure = buildVerifySupabaseMock({
			tokenData: {
				id: 7,
				auth_client_id: 42,
				expires_at: new Date(Date.now() + 60_000).toISOString(),
				revoked_at: null,
				created_at: "2026-01-01T00:00:00.000Z",
			},
			clientError: { message: "client lookup failed" },
		});
		await expect(verifyMachineToken("token", clientFailure.supabase)).rejects.toThrow(
			"Failed to load auth client identity: client lookup failed",
		);

		const missingClient = buildVerifySupabaseMock({
			tokenData: {
				id: 7,
				auth_client_id: 42,
				expires_at: new Date(Date.now() + 60_000).toISOString(),
				revoked_at: null,
				created_at: "2026-01-01T00:00:00.000Z",
			},
		});
		await expect(verifyMachineToken("token", missingClient.supabase)).rejects.toThrow(
			"Failed to load auth client identity: client not found",
		);
	});

	it("requires Supabase configuration when no client is provided", async () => {
		Reflect.deleteProperty(process.env, "SUPABASE_URL");

		await expect(verifyMachineToken("token")).rejects.toBeInstanceOf(MachineTokenError);
		await expect(verifyMachineToken("token")).rejects.toThrow("SUPABASE_URL is required");
	});
});
