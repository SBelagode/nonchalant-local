import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { SupabaseClient } from "@supabase/supabase-js";

const mockGetUserByJwt = jest.fn();

jest.mock("./get-user.ts", () => ({
	__esModule: true,
	getUserByJwt: (...args: unknown[]) => mockGetUserByJwt(...args),
}));

import {
	buildInsertAuditFields,
	buildUpdateAuditFields,
	getAuditUserIdFromJwt,
	omitAutoManagedAuditColumns,
	requireServiceRoleAuditUserId,
	withInsertAuditFields,
	withUpdateAuditFields,
} from "./audit-fields";

type ListUsersResponse = {
	data: {
		users?: Array<{ id?: string; email?: string | null }>;
		nextPage?: number | null;
	};
	error: { message: string } | null;
};

const mockListUsers = jest.fn();

function createSupabaseClientMock() {
	return {
		auth: {
			admin: {
				listUsers: (...args: unknown[]) => mockListUsers(...args),
			},
		},
	} as unknown as Pick<SupabaseClient, "auth">;
}

describe("audit-fields", () => {
	const originalAuditUserEmail = process.env.SUPABASE_AUDIT_USER_EMAIL;
	const originalServiceRoleAuditUserEmail = process.env.SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL;

	beforeEach(() => {
		jest.clearAllMocks();
		delete process.env.SUPABASE_AUDIT_USER_EMAIL;
		delete process.env.SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL;
	});

	afterEach(() => {
		if (originalAuditUserEmail === undefined) {
			delete process.env.SUPABASE_AUDIT_USER_EMAIL;
		} else {
			process.env.SUPABASE_AUDIT_USER_EMAIL = originalAuditUserEmail;
		}

		if (originalServiceRoleAuditUserEmail === undefined) {
			delete process.env.SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL;
		} else {
			process.env.SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL = originalServiceRoleAuditUserEmail;
		}
	});

	it("builds insert audit fields", () => {
		expect(buildInsertAuditFields("user-1")).toEqual({
			created_by_user_id: "user-1",
			modified_by_user_id: "user-1",
		});
	});

	it("builds update audit fields", () => {
		expect(buildUpdateAuditFields("user-2")).toEqual({
			modified_by_user_id: "user-2",
		});
	});

	it("adds insert audit fields to a row", () => {
		expect(withInsertAuditFields({ foo: "bar" }, "user-3")).toEqual({
			foo: "bar",
			created_by_user_id: "user-3",
			modified_by_user_id: "user-3",
		});
	});

	it("adds update audit fields to a row", () => {
		expect(withUpdateAuditFields({ foo: "bar" }, "user-4")).toEqual({
			foo: "bar",
			modified_by_user_id: "user-4",
		});
	});

	it("omits auto-managed audit columns", () => {
		expect(
			omitAutoManagedAuditColumns({
				id: 1,
				created_by_user_id: "created-user",
				modified_by_user_id: "modified-user",
				created_datetime_utc: "2025-01-01T00:00:00Z",
				modified_datetime_utc: "2025-01-02T00:00:00Z",
				name: "row",
			}),
		).toEqual({
			id: 1,
			name: "row",
		});
	});

	it("resolves audit user id from jwt", async () => {
		mockGetUserByJwt.mockResolvedValue({ id: "jwt-user-1" });

		await expect(getAuditUserIdFromJwt("jwt-token")).resolves.toBe("jwt-user-1");
		expect(mockGetUserByJwt).toHaveBeenCalledWith("jwt-token");
	});

	it("uses configured audit email to resolve the service role user", async () => {
		process.env.SUPABASE_AUDIT_USER_EMAIL = " Audit@Example.com ";
		mockListUsers.mockResolvedValue({
			data: {
				users: [
					{ id: "user-0", email: "other@example.com" },
					{ id: "audit-user-1", email: "audit@example.com" },
				],
				nextPage: null,
			},
			error: null,
		} satisfies ListUsersResponse);

		await expect(requireServiceRoleAuditUserId(createSupabaseClientMock())).resolves.toBe(
			"audit-user-1",
		);
		expect(mockListUsers).toHaveBeenCalledWith({
			page: 1,
			perPage: 1000,
		});
	});

	it("falls back to the default audit email and paginates until a match is found", async () => {
		mockListUsers
			.mockResolvedValueOnce({
				data: {
					users: [{ id: "user-0", email: "other@example.com" }],
					nextPage: 2,
				},
				error: null,
			} satisfies ListUsersResponse)
			.mockResolvedValueOnce({
				data: {
					users: [{ id: "audit-user-2", email: "mr4217@columbia.edu" }],
					nextPage: null,
				},
				error: null,
			} satisfies ListUsersResponse);

		await expect(requireServiceRoleAuditUserId(createSupabaseClientMock())).resolves.toBe(
			"audit-user-2",
		);
		expect(mockListUsers).toHaveBeenNthCalledWith(1, {
			page: 1,
			perPage: 1000,
		});
		expect(mockListUsers).toHaveBeenNthCalledWith(2, {
			page: 2,
			perPage: 1000,
		});
	});

	it("throws when listUsers returns an error", async () => {
		process.env.SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL = "audit@example.com";
		mockListUsers.mockResolvedValue({
			data: {},
			error: { message: "list users failed" },
		} satisfies ListUsersResponse);

		await expect(requireServiceRoleAuditUserId(createSupabaseClientMock())).rejects.toThrow(
			"Failed to resolve audit user for audit@example.com: list users failed",
		);
	});

	it("throws when no matching auth user exists", async () => {
		process.env.SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL = "missing@example.com";
		mockListUsers.mockResolvedValue({
			data: {
				users: undefined,
				nextPage: 2,
			},
			error: null,
		} satisfies ListUsersResponse);

		await expect(requireServiceRoleAuditUserId(createSupabaseClientMock())).rejects.toThrow(
			"Could not find Supabase auth user for missing@example.com. Create that user in this environment or override the audit email with SUPABASE_AUDIT_USER_EMAIL or SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL.",
		);
	});

	it("throws when the final page has no matching auth user", async () => {
		process.env.SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL = "missing@example.com";
		mockListUsers.mockResolvedValue({
			data: {
				users: [{ id: "user-0", email: "other@example.com" }],
				nextPage: null,
			},
			error: null,
		} satisfies ListUsersResponse);

		await expect(requireServiceRoleAuditUserId(createSupabaseClientMock())).rejects.toThrow(
			"Could not find Supabase auth user for missing@example.com. Create that user in this environment or override the audit email with SUPABASE_AUDIT_USER_EMAIL or SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL.",
		);
	});
});
