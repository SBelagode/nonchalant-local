import type { H3Event } from "h3";
import { createError, getRequestHeader } from "h3";
import { getUserByJwt } from "~/utils/get-user";
import { MachineTokenError, verifyMachineToken } from "~/utils/machine-token";

export type UserAuthPrincipal = {
	type: "user";
	userId: string;
	token: string;
};

export type MachineAuthPrincipal = {
	type: "machine";
	authClientRowId: number;
	clientId: string;
	token: string;
	scopes: string[];
};

export type AuthPrincipal = UserAuthPrincipal | MachineAuthPrincipal;

function unauthorized(message: string): never {
	throw createError({
		statusCode: 401,
		statusMessage: "Unauthorized",
		message,
	});
}

function forbidden(message: string): never {
	throw createError({
		statusCode: 403,
		statusMessage: "Forbidden",
		message,
	});
}

function machineTokenFailure(error: MachineTokenError): never {
	throw createError({
		statusCode: error.statusCode,
		statusMessage: error.statusCode === 401 ? "Unauthorized" : "Server Error",
		message: error.message,
		data: {
			error: error.code,
			error_description: error.message,
		},
	});
}

export function extractBearerToken(authorizationHeader: string | undefined) {
	if (!authorizationHeader) {
		unauthorized("Missing authorization header");
	}

	const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
	if (!match?.[1]?.trim()) {
		unauthorized("Invalid authorization header");
	}

	return match[1].trim();
}

export async function authenticateRequest(event: H3Event): Promise<AuthPrincipal> {
	const token = extractBearerToken(getRequestHeader(event, "authorization"));

	try {
		const machineToken = await verifyMachineToken(token);
		if (machineToken) {
			return {
				type: "machine",
				authClientRowId: machineToken.authClientRowId,
				clientId: machineToken.clientId,
				scopes: machineToken.scopes,
				token,
			};
		}
	} catch (error) {
		if (error instanceof MachineTokenError) {
			machineTokenFailure(error);
		}

		throw error;
	}

	try {
		const user = await getUserByJwt(token);
		return {
			type: "user",
			userId: user.id,
			token,
		};
	} catch {
		unauthorized("Invalid authorization token");
	}
}

export function requireScope(principal: AuthPrincipal, scope: string) {
	if (principal.type === "user") {
		return;
	}

	if (!principal.scopes.includes(scope)) {
		forbidden(`Missing required scope: ${scope}`);
	}
}
