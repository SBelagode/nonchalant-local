import type { RequestDbContext } from "./request-db-context";

export function buildActorInsertFields(context: RequestDbContext) {
	if (context.type === "user") {
		return {
			created_by_user_id: context.userId,
			modified_by_user_id: context.userId,
		};
	}

	return {
		created_by_user_id: null,
		modified_by_user_id: null,
		created_by_client_id: context.clientId,
		modified_by_client_id: context.clientId,
	};
}

export function buildActorUpdateFields(context: RequestDbContext) {
	if (context.type === "user") {
		return {
			modified_by_user_id: context.userId,
		};
	}

	return {
		modified_by_user_id: null,
		modified_by_client_id: context.clientId,
	};
}

export function getProfileIdForContext(context: RequestDbContext) {
	return context.type === "user" ? context.userId : null;
}
