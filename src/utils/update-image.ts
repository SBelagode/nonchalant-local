import { createClient } from "@supabase/supabase-js";
import { getAuditUserIdFromJwt, withUpdateAuditFields } from "~/utils/audit-fields";
import { embedText } from "~/utils/embeddings";
import { getImage, getImageForContext } from "~/utils/get-image";
import { buildActorUpdateFields } from "./request-actor-fields";
import type { RequestDbContext } from "./request-db-context";

function getSupabaseClient(jwt: string) {
	return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
		global: {
			headers: {
				Authorization: `Bearer ${jwt}`,
			},
		},
	});
}

export async function updateCelebrityRecognitionOnImage(
	jwt: string,
	imageId: string,
	celebrityRecognition: string,
) {
	try {
		const supabaseClient = getSupabaseClient(jwt);
		const userId = await getAuditUserIdFromJwt(jwt);

		const { error } = await supabaseClient
			.from("images")
			.update(
				withUpdateAuditFields(
					{
						celebrity_recognition: celebrityRecognition,
					},
					userId,
				),
			)
			.eq("id", imageId);

		if (error) {
			throw error;
		}
	} catch (error) {
		console.error("Error updating celebrity recognition on image:", error);
		throw error;
	}
}

export async function updateCelebrityRecognitionOnImageForContext(
	context: RequestDbContext,
	imageId: string,
	celebrityRecognition: string,
) {
	try {
		const { error } = await context.supabase
			.from("images")
			.update({
				celebrity_recognition: celebrityRecognition,
				...buildActorUpdateFields(context),
			})
			.eq("id", imageId);

		if (error) {
			throw error;
		}
	} catch (error) {
		console.error("Error updating celebrity recognition on image:", error);
		throw error;
	}
}

export async function updateImageDescriptionOnImage(
	jwt: string,
	imageId: string,
	imageDescription: string,
) {
	try {
		const supabaseClient = getSupabaseClient(jwt);
		const userId = await getAuditUserIdFromJwt(jwt);

		const { error } = await supabaseClient
			.from("images")
			.update(
				withUpdateAuditFields(
					{
						image_description: imageDescription,
					},
					userId,
				),
			)
			.eq("id", imageId);

		if (error) {
			throw error;
		}
	} catch (error) {
		console.error("Error updating image description on image:", error);
		throw error;
	}
}

export async function updateImageDescriptionOnImageForContext(
	context: RequestDbContext,
	imageId: string,
	imageDescription: string,
) {
	try {
		const { error } = await context.supabase
			.from("images")
			.update({
				image_description: imageDescription,
				...buildActorUpdateFields(context),
			})
			.eq("id", imageId);

		if (error) {
			throw error;
		}
	} catch (error) {
		console.error("Error updating image description on image:", error);
		throw error;
	}
}

export async function updateEmbeddingsOnImage(jwt: string, imageId: string) {
	try {
		const image = await getImage(imageId, jwt);
		const imageDescription = image.image_description;

		if (!imageDescription) {
			throw new Error("image_description is required to generate embeddings");
		}

		const supabaseClient = getSupabaseClient(jwt);
		const userId = await getAuditUserIdFromJwt(jwt);
		const embedding = await embedText(imageDescription);

		const { error } = await supabaseClient
			.from("images")
			.update(
				withUpdateAuditFields(
					{
						embedding,
					},
					userId,
				),
			)
			.eq("id", imageId);

		if (error) {
			throw error;
		}
	} catch (error) {
		console.error("Error updating embeddings on image:", error);
		throw error;
	}
}

export async function updateEmbeddingsOnImageForContext(
	context: RequestDbContext,
	imageId: string,
) {
	try {
		const image = await getImageForContext(imageId, context);
		const imageDescription = image.image_description;

		if (!imageDescription) {
			throw new Error("image_description is required to generate embeddings");
		}

		const embedding = await embedText(imageDescription);

		const { error } = await context.supabase
			.from("images")
			.update({
				embedding,
				...buildActorUpdateFields(context),
			})
			.eq("id", imageId);

		if (error) {
			throw error;
		}
	} catch (error) {
		console.error("Error updating embeddings on image:", error);
		throw error;
	}
}
