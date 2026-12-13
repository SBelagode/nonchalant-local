import { createError } from "h3";
import { getUserUsingAuthorizationHeader } from "~/utils/get-user";
import { postSlackMessage } from "~/utils/post-slack-message";

export default defineEventHandler(async (event) => {
	const authorizationHeader = event.headers.get("Authorization");

	try {
		if (!authorizationHeader) {
			throw createError({
				statusCode: 401,
				statusMessage: "Unauthorized",
				message: "Missing authorization header",
			});
		}

		await getUserUsingAuthorizationHeader(authorizationHeader);

		const { channel, message } = await readBody<{
			channel?: string;
			message?: string;
		}>(event);

		if (!channel) {
			throw createError({
				statusCode: 400,
				statusMessage: "Bad Request",
				message: "Missing channel in POST body",
			});
		}

		if (!message) {
			throw createError({
				statusCode: 400,
				statusMessage: "Bad Request",
				message: "Missing message in POST body",
			});
		}

		await postSlackMessage(channel, message);

		return { success: true };
	} catch (error: unknown) {
		console.error("Error posting Slack message:", error);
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
