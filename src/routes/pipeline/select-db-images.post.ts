import { createError } from "h3";
import { authenticateRequest, requireScope } from "~/utils/authenticate-request";
import { createRequestDbContext } from "~/utils/request-db-context";
import { selectDbImagesForContext } from "~/utils/select-db-images";

type SelectDbImagesBody = {
	imageLimit?: unknown;
};

const MAX_IMAGE_LIMIT = 25;

function normalizeImageLimit(value: unknown) {
	if (value == null) {
		return undefined;
	}

	if (!Number.isInteger(value) || value < 1 || value > MAX_IMAGE_LIMIT) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `imageLimit must be an integer between 1 and ${MAX_IMAGE_LIMIT}`,
		});
	}

	return value;
}

function normalizeBody(body: unknown) {
	if (body == null) {
		return { imageLimit: undefined };
	}

	if (typeof body !== "object" || Array.isArray(body)) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "Request body must be an object",
		});
	}

	const requestBody = body as Partial<SelectDbImagesBody>;

	return {
		imageLimit: normalizeImageLimit(requestBody.imageLimit),
	};
}

export default defineEventHandler(async (event) => {
	try {
		const principal = await authenticateRequest(event);
		requireScope(principal, "images:write");
		const context = createRequestDbContext(principal);
		const body = normalizeBody(await readBody(event));

		return await selectDbImagesForContext(context, {
			selectedImageLimit: body.imageLimit,
		});
	} catch (error: unknown) {
		console.error("Error selecting DB images:", error);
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
