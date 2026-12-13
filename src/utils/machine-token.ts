import { randomBytes } from "node:crypto";
import { type SupabaseClient, createClient } from "@supabase/supabase-js";
import { sha256Hex } from "~/utils/client-secret";

export const MACHINE_TOKEN_EXPIRES_IN_SECONDS = 5 * 60;
export const MACHINE_TOKEN_SCOPES = ["captions:write", "images:write"] as const;

const MACHINE_TOKEN_SCOPE = MACHINE_TOKEN_SCOPES.join(" ");

export type MachineTokenInput = {
	authClientRowId: number;
	clientId: string;
};

export type IssuedMachineToken = {
	accessToken: string;
	expiresIn: number;
	tokenType: "Bearer";
	scope: string;
	subjectType: "client";
};

export type VerifiedMachineToken = {
	authClientRowId: number;
	clientId: string;
	scopes: string[];
	issuedAt: string;
	expiresAt: string;
	tokenId: number;
};

type AuthTokenRow = {
	id: number;
	auth_client_id: number;
	expires_at: string;
	revoked_at: string | null;
	created_at: string;
};

type AuthClientIdentityRow = {
	id: number;
	client_id: string;
};

export class MachineTokenError extends Error {
	statusCode: number;
	code: "invalid_token" | "server_error";

	constructor(statusCode: number, code: "invalid_token" | "server_error", message: string) {
		super(message);
		this.statusCode = statusCode;
		this.code = code;
	}
}

function requireEnv(name: string) {
	const value = process.env[name]?.trim();
	if (!value) {
		throw new MachineTokenError(500, "server_error", `${name} is required`);
	}

	return value;
}

function createSupabaseServiceClient(): SupabaseClient {
	return createClient(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_SERVICE_ROLE_KEY"), {
		auth: {
			autoRefreshToken: false,
			persistSession: false,
		},
	});
}

function requireNonBlank(value: string, label: string) {
	const normalized = value.trim();
	if (!normalized) {
		throw new Error(`${label} must not be blank`);
	}
	return normalized;
}

function requirePositiveInteger(value: number, label: string) {
	if (!Number.isSafeInteger(value) || value < 1) {
		throw new Error(`${label} must be a positive integer`);
	}
}

function getMachineTokenExpiresInSeconds() {
	const raw = process.env.OAUTH_ACCESS_TOKEN_TTL_SECONDS?.trim();
	if (!raw) {
		return MACHINE_TOKEN_EXPIRES_IN_SECONDS;
	}

	const parsed = Number(raw);
	if (!Number.isInteger(parsed) || parsed <= 0) {
		throw new MachineTokenError(
			500,
			"server_error",
			"OAUTH_ACCESS_TOKEN_TTL_SECONDS must be a positive integer",
		);
	}

	return parsed;
}

function createOpaqueAccessToken() {
	return randomBytes(32).toString("base64url");
}

async function loadClientIdentity(
	supabase: SupabaseClient,
	authClientRowId: number,
): Promise<AuthClientIdentityRow> {
	const { data, error } = await supabase
		.from("auth_clients")
		.select("id, client_id")
		.eq("id", authClientRowId)
		.single<AuthClientIdentityRow>();

	if (error || !data) {
		throw new MachineTokenError(
			500,
			"server_error",
			`Failed to load auth client identity: ${error?.message ?? "client not found"}`,
		);
	}

	return data;
}

export async function issueMachineToken(
	supabase: SupabaseClient,
	input: MachineTokenInput,
): Promise<IssuedMachineToken> {
	requirePositiveInteger(input.authClientRowId, "authClientRowId");
	const clientId = requireNonBlank(input.clientId, "clientId");
	const expiresIn = getMachineTokenExpiresInSeconds();
	const accessToken = createOpaqueAccessToken();
	const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

	const { error } = await supabase.from("auth_tokens").insert({
		access_token_hash: sha256Hex(accessToken),
		auth_client_id: input.authClientRowId,
		expires_at: expiresAt,
	});

	if (error) {
		throw new MachineTokenError(
			500,
			"server_error",
			`Failed to store access token: ${error.message}`,
		);
	}

	return {
		accessToken,
		expiresIn,
		tokenType: "Bearer",
		scope: MACHINE_TOKEN_SCOPE,
		subjectType: "client",
	};
}

export async function verifyMachineToken(
	token: string,
	supabase: SupabaseClient = createSupabaseServiceClient(),
): Promise<VerifiedMachineToken | null> {
	const normalizedToken = requireNonBlank(token, "token");
	const { data, error } = await supabase
		.from("auth_tokens")
		.select("id, auth_client_id, expires_at, revoked_at, created_at")
		.eq("access_token_hash", sha256Hex(normalizedToken))
		.maybeSingle<AuthTokenRow>();

	if (error) {
		throw new MachineTokenError(500, "server_error", `Token lookup failed: ${error.message}`);
	}

	if (!data) {
		return null;
	}

	if (data.revoked_at) {
		throw new MachineTokenError(401, "invalid_token", "Access token has been revoked");
	}

	if (new Date(data.expires_at).getTime() <= Date.now()) {
		throw new MachineTokenError(401, "invalid_token", "Access token has expired");
	}

	const client = await loadClientIdentity(supabase, data.auth_client_id);

	return {
		authClientRowId: data.auth_client_id,
		clientId: client.client_id,
		scopes: [...MACHINE_TOKEN_SCOPES],
		issuedAt: data.created_at,
		expiresAt: data.expires_at,
		tokenId: data.id,
	};
}
