import { createClient } from "@supabase/supabase-js";
import { withInsertAuditFields } from "~/utils/audit-fields";
import { isLocalMode } from "~/local/config";
import { localImageStorage } from "~/local/storage";
import type { RequestDbContext, RequestSupabaseClient } from "./request-db-context";

function getSupabaseClient(jwt: string) {
	return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
		global: {
			headers: {
				Authorization: `Bearer ${jwt}`,
			},
		},
	});
}

function buildImageUrl(key: string) {
	// Local storage: a stable reference to the local API, never a signed (expiring) URL.
	if (isLocalMode()) return localImageStorage().referenceUrl(key);
	const domainRoot: string = process.env.BASE_DOMAIN;
	return `https://images.${domainRoot}/${key}`;
}

function buildUserImageRow(imageId: string, key: string, userId: string, isCommonUse: boolean) {
	return withInsertAuditFields(
		{
			id: imageId,
			url: buildImageUrl(key),
			profile_id: userId,
			created_by_client_id: null,
			modified_by_client_id: null,
			is_common_use: isCommonUse,
			is_public: isCommonUse,
		},
		userId,
	);
}

function buildMachineImageRow(
	imageId: string,
	key: string,
	clientId: string,
	isCommonUse: boolean,
) {
	return {
		id: imageId,
		url: buildImageUrl(key),
		profile_id: null,
		created_by_user_id: null,
		modified_by_user_id: null,
		created_by_client_id: clientId,
		modified_by_client_id: clientId,
		is_common_use: isCommonUse,
		is_public: isCommonUse,
	};
}

async function insertImageRow(
	supabaseClient: Pick<RequestSupabaseClient, "from">,
	newImage: ReturnType<typeof buildUserImageRow> | ReturnType<typeof buildMachineImageRow>,
) {
	const { error } = await supabaseClient.from("images").insert(newImage);

	if (error) {
		throw error;
	}

	return newImage;
}

export async function insertImage(
	jwt: string,
	imageId: string,
	key: string,
	userId: string,
	isCommonUse: boolean,
) {
	try {
		const supabaseClient = getSupabaseClient(jwt);
		const newImage = buildUserImageRow(imageId, key, userId, isCommonUse);
		return await insertImageRow(supabaseClient, newImage);
	} catch (error) {
		console.error("Error inserting Image:", error);
		throw error;
	}
}

export async function insertImageForContext(
	context: RequestDbContext,
	imageId: string,
	key: string,
	isCommonUse: boolean,
) {
	try {
		const newImage =
			context.type === "user"
				? buildUserImageRow(imageId, key, context.userId, isCommonUse)
				: buildMachineImageRow(imageId, key, context.clientId, isCommonUse);

		return await insertImageRow(context.supabase, newImage);
	} catch (error) {
		console.error("Error inserting Image:", error);
		throw error;
	}
}
