import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createClient } from "@supabase/supabase-js";
import { createRequestDbContext } from "./request-db-context";

jest.mock("@supabase/supabase-js", () => ({
	createClient: jest.fn(() => ({ from: jest.fn() })),
}));

const mockCreateClient = createClient as jest.MockedFunction<typeof createClient>;

describe("createRequestDbContext", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.SUPABASE_URL = "https://test.supabase.co";
		process.env.SUPABASE_ANON_KEY = "anon-key";
		process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
	});

	it("creates a user context backed by a Supabase anon client with the user token", () => {
		const context = createRequestDbContext({
			type: "user",
			userId: "user-1",
			token: "user-jwt",
		});

		expect(context).toMatchObject({
			type: "user",
			userId: "user-1",
			token: "user-jwt",
		});
		expect(mockCreateClient).toHaveBeenCalledWith("https://test.supabase.co", "anon-key", {
			global: {
				headers: {
					Authorization: "Bearer user-jwt",
				},
			},
		});
	});

	it("creates a machine context backed by a Supabase service-role client", () => {
		const context = createRequestDbContext({
			type: "machine",
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write"],
		});

		expect(context).toMatchObject({
			type: "machine",
			authClientRowId: 42,
			clientId: "ncl_machine",
			token: "machine-jwt",
			scopes: ["images:write"],
		});
		expect(mockCreateClient).toHaveBeenCalledWith("https://test.supabase.co", "service-role-key", {
			auth: {
				autoRefreshToken: false,
				persistSession: false,
			},
		});
	});

	it("throws when the required Supabase environment is missing", () => {
		process.env.SUPABASE_SERVICE_ROLE_KEY = "";

		expect(() =>
			createRequestDbContext({
				type: "machine",
				authClientRowId: 42,
				clientId: "ncl_machine",
				token: "machine-jwt",
				scopes: ["images:write"],
			}),
		).toThrow("SUPABASE_SERVICE_ROLE_KEY is required");
	});
});
