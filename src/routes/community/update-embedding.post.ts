import { createError } from "h3";
import { getUserUsingAuthorizationHeader } from "~/utils/get-user";
import { stripBearer } from "~/utils/strip-bearer";
import { updateCommunityContextEmbedding } from "~/utils/update-community-contexts";

export default defineEventHandler(async (event) => {
	const authorizationHeader = event.headers.get("Authorization");

	try {
		const { communityContextId } = await readBody<{ communityContextId?: number }>(event);

		if (communityContextId == null || Number.isNaN(Number(communityContextId))) {
			throw createError({
				statusCode: 400,
				statusMessage: "Bad Request",
				message: "Missing or invalid communityContextId in POST body",
			});
		}

		if (!authorizationHeader) {
			throw createError({
				statusCode: 401,
				statusMessage: "Unauthorized",
				message: "Missing authorization header",
			});
		}

		const jwt: string = await stripBearer(authorizationHeader);
		await getUserUsingAuthorizationHeader(authorizationHeader);
		await updateCommunityContextEmbedding(jwt, Number(communityContextId));

		return { status: "ok" };
	} catch (error: unknown) {
		console.error("Error updating community context embedding:", error);
		const e = error as Partial<{
			statusCode: number;
			statusMessage: string;
			message: string;
			data: unknown;
		}> &
			Error;
		throw createError({
			statusCode: e?.statusCode || 500,
			statusMessage: e?.statusMessage || "Server Error",
			message: e?.message || "Unexpected error",
			data: e?.data,
		});
	}
});
