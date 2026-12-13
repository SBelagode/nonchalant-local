import type { SupabaseClient } from "@supabase/supabase-js";

type AuditRow = Record<string, unknown>;
type AuthAdminListUser = {
	id?: string;
	email?: string | null;
};
type AuthAdminListUsersData = {
	users?: AuthAdminListUser[];
	nextPage?: number | null;
};

const DEFAULT_SERVICE_ROLE_AUDIT_EMAIL = "mr4217@columbia.edu";
const SERVICE_ROLE_AUDIT_USER_EMAIL_ENV_VARS = [
	"SUPABASE_AUDIT_USER_EMAIL",
	"SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL",
] as const;
const LIST_USERS_PAGE_SIZE = 1000;

export function buildInsertAuditFields(userId: string) {
	return {
		created_by_user_id: userId,
		modified_by_user_id: userId,
	};
}

export function buildUpdateAuditFields(userId: string) {
	return {
		modified_by_user_id: userId,
	};
}

export async function getAuditUserIdFromJwt(jwt: string) {
	// Load JWT helpers only when needed so ts-node scripts can import audit helpers
	// without depending on Nitro's "~" alias resolution or preloaded env vars.
	const { getUserByJwt } = await import("./get-user.ts");
	const user = await getUserByJwt(jwt);
	return user.id;
}

function getServiceRoleAuditEmail() {
	for (const envVar of SERVICE_ROLE_AUDIT_USER_EMAIL_ENV_VARS) {
		const value = process.env[envVar]?.trim();
		if (value) {
			return value;
		}
	}

	return DEFAULT_SERVICE_ROLE_AUDIT_EMAIL;
}

export async function requireServiceRoleAuditUserId(supabase: Pick<SupabaseClient, "auth">) {
	const auditEmail = getServiceRoleAuditEmail().toLowerCase();
	let page = 1;

	while (true) {
		const response = await supabase.auth.admin.listUsers({
			page,
			perPage: LIST_USERS_PAGE_SIZE,
		});

		if (response.error) {
			throw new Error(`Failed to resolve audit user for ${auditEmail}: ${response.error.message}`);
		}

		const data = response.data as AuthAdminListUsersData;
		const users = Array.isArray(data.users) ? data.users : [];
		const matchingUser = users.find((user) => user.email?.trim().toLowerCase() === auditEmail);
		if (matchingUser?.id) {
			return matchingUser.id;
		}

		const nextPage = typeof data.nextPage === "number" ? data.nextPage : null;
		if (nextPage == null || users.length === 0) {
			break;
		}

		page = nextPage;
	}

	throw new Error(
		`Could not find Supabase auth user for ${auditEmail}. ` +
			`Create that user in this environment or override the audit email with ` +
			`SUPABASE_AUDIT_USER_EMAIL or SUPABASE_SERVICE_ROLE_AUDIT_USER_EMAIL.`,
	);
}

export function withInsertAuditFields<T extends AuditRow>(row: T, userId: string) {
	return {
		...row,
		...buildInsertAuditFields(userId),
	};
}

export function withUpdateAuditFields<T extends AuditRow>(row: T, userId: string) {
	return {
		...row,
		...buildUpdateAuditFields(userId),
	};
}

export function omitAutoManagedAuditColumns<T extends AuditRow>(row: T) {
	const strippedRow = { ...row };
	delete strippedRow.created_by_user_id;
	delete strippedRow.modified_by_user_id;
	delete strippedRow.created_datetime_utc;
	delete strippedRow.modified_datetime_utc;
	return strippedRow;
}
