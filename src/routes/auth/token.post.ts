import { createClient } from "@supabase/supabase-js";
import { createError, readBody, setHeader } from "h3";
import { verifyClientSecret } from "~/utils/client-secret";
import { issueMachineToken } from "~/utils/machine-token";

type AuthClientRow = {
	id: number;
	client_id: string;
	client_secret_hash: string | null;
};

type TokenRequest = {
	grantType: string;
	clientId: string;
	clientSecret: string;
};

const DUMMY_CLIENT_SECRET_HASH = "0000000000000000000000000000000000000000000000000000000000000000";

function oauthError(
	statusCode: number,
	error: string,
	errorDescription: string,
	statusMessage: string,
): never {
	throw createError({
		statusCode,
		statusMessage,
		message: errorDescription,
		data: {
			error,
			error_description: errorDescription,
		},
	});
}

function requireStringField(body: Record<string, unknown>, field: string) {
	const value = body[field];
	if (typeof value !== "string" || value.trim() === "") {
		oauthError(400, "invalid_request", `Missing or invalid ${field}`, "Bad Request");
	}

	return value.trim();
}

function parseTokenRequest(body: unknown): TokenRequest {
	if (body == null || typeof body !== "object" || Array.isArray(body)) {
		oauthError(400, "invalid_request", "Request body must be an object", "Bad Request");
	}

	const requestBody = body as Record<string, unknown>;
	const grantType = requireStringField(requestBody, "grant_type");
	if (grantType !== "client_credentials") {
		oauthError(
			400,
			"unsupported_grant_type",
			"grant_type must be client_credentials",
			"Bad Request",
		);
	}

	return {
		grantType,
		clientId: requireStringField(requestBody, "client_id"),
		clientSecret: requireStringField(requestBody, "client_secret"),
	};
}

export default defineEventHandler(async (event) => {
	setHeader(event, "Cache-Control", "no-store");
	setHeader(event, "Pragma", "no-cache");

	const request = parseTokenRequest(await readBody(event));
	const supabaseUrl = process.env.SUPABASE_URL;
	const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

	if (!supabaseUrl || !serviceRoleKey) {
		oauthError(500, "server_error", "Token service is not configured", "Server Error");
	}

	const supabase = createClient(supabaseUrl, serviceRoleKey, {
		auth: {
			autoRefreshToken: false,
			persistSession: false,
		},
	});

	const { data, error } = await supabase
		.from("auth_clients")
		.select("id,client_id,client_secret_hash")
		.eq("client_id", request.clientId)
		.maybeSingle();

	if (error) {
		console.error("Failed to look up auth client:", error.message);
		oauthError(500, "server_error", "Token service failed", "Server Error");
	}

	const client = data as AuthClientRow | null;
	const secretIsValid = await verifyClientSecret(
		request.clientSecret,
		client?.client_secret_hash ?? DUMMY_CLIENT_SECRET_HASH,
	);

	if (!client || !client.client_secret_hash || !secretIsValid) {
		oauthError(401, "invalid_client", "Invalid client credentials", "Unauthorized");
	}

	let issuedToken: Awaited<ReturnType<typeof issueMachineToken>>;
	try {
		issuedToken = await issueMachineToken(supabase, {
			authClientRowId: client.id,
			clientId: client.client_id,
		});
	} catch (error) {
		console.error("Failed to issue machine token:", error);
		oauthError(500, "server_error", "Token service failed", "Server Error");
	}

	return {
		access_token: issuedToken.accessToken,
		token_type: issuedToken.tokenType,
		expires_in: issuedToken.expiresIn,
		scope: issuedToken.scope,
		subject_type: issuedToken.subjectType,
	};
});
