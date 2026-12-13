import { type SupabaseClient, createClient } from "@supabase/supabase-js";
import type { Database } from "~/types/supabase";
import type {
	AuthPrincipal,
	MachineAuthPrincipal,
	UserAuthPrincipal,
} from "./authenticate-request";

export type RequestSupabaseClient = SupabaseClient<Database>;

export type UserRequestDbContext = {
	type: "user";
	userId: string;
	// Background workers retain the actor, but never the caller's bearer token.
	token?: string;
	supabase: RequestSupabaseClient;
};

export type MachineRequestDbContext = {
	type: "machine";
	authClientRowId?: number;
	clientId: string;
	token?: string;
	scopes?: string[];
	supabase: RequestSupabaseClient;
};

export type RequestDbContext = UserRequestDbContext | MachineRequestDbContext;

function requireEnv(name: string) {
	const value = process.env[name]?.trim();
	if (!value) {
		throw new Error(`${name} is required`);
	}

	return value;
}

function createUserSupabaseClient(token: string): RequestSupabaseClient {
	return createClient<Database>(requireEnv("SUPABASE_URL"), requireEnv("SUPABASE_ANON_KEY"), {
		global: {
			headers: {
				Authorization: `Bearer ${token}`,
			},
		},
	});
}

function createMachineSupabaseClient(): RequestSupabaseClient {
	return createClient<Database>(
		requireEnv("SUPABASE_URL"),
		requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
		{
			auth: {
				autoRefreshToken: false,
				persistSession: false,
			},
		},
	);
}

function createUserContext(principal: UserAuthPrincipal): UserRequestDbContext {
	return {
		type: "user",
		userId: principal.userId,
		token: principal.token,
		supabase: createUserSupabaseClient(principal.token),
	};
}

function createMachineContext(principal: MachineAuthPrincipal): MachineRequestDbContext {
	return {
		type: "machine",
		authClientRowId: principal.authClientRowId,
		clientId: principal.clientId,
		token: principal.token,
		scopes: principal.scopes,
		supabase: createMachineSupabaseClient(),
	};
}

export function createRequestDbContext(principal: AuthPrincipal): RequestDbContext {
	if (principal.type === "user") {
		return createUserContext(principal);
	}

	return createMachineContext(principal);
}
