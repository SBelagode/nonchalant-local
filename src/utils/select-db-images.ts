import type { RequestDbContext } from "./request-db-context";
import { scoreImagesForHumorPotential } from "./score-images-for-humor-potential";

const SELECTED_IMAGE_LIMIT = 25;
const RANDOM_IMAGE_POOL_LIMIT = 100;
const SUPPORTED_LLM_IMAGE_EXTENSIONS = new Set(["png", "jpeg", "gif", "webp"]);

export type SelectDbImagesOptions = {
	selectedImageLimit?: number;
};

export type SelectedDbImage = {
	imageId: string;
	imageUrl: string;
};

function getImageUrlExtension(imageUrl: string) {
	try {
		const pathname = new URL(imageUrl).pathname.toLowerCase();
		return pathname.split(".").pop() ?? "";
	} catch {
		return "";
	}
}

function isSupportedLlmImageUrl(imageUrl: string) {
	return SUPPORTED_LLM_IMAGE_EXTENSIONS.has(getImageUrlExtension(imageUrl));
}

export async function selectDbImagesForContext(
	context: RequestDbContext,
	options: SelectDbImagesOptions = {},
) {
	const selectedImageLimit = options.selectedImageLimit ?? SELECTED_IMAGE_LIMIT;

	const { data, error } = await context.supabase.rpc("select_random_images", {
		limit_count: RANDOM_IMAGE_POOL_LIMIT,
	});

	if (error) {
		throw error;
	}

	const uploadedImages = (data ?? [])
		.filter((image) => isSupportedLlmImageUrl(image.url))
		.slice(0, selectedImageLimit)
		.map((image): SelectedDbImage => {
			return {
				imageId: image.id,
				imageUrl: image.url,
			};
		});

	const errors: Array<{ imageId: string; message: string }> = [];

	const { scoredImages, errors: scoringErrors } =
		await scoreImagesForHumorPotential(uploadedImages, context);

	const scoredImagesByImageId = new Map(
		scoredImages.map((scoredImage) => [scoredImage.imageId, scoredImage]),
	);

	return {
		uploadedImages: uploadedImages.map((image) => {
			const scoredImage = scoredImagesByImageId.get(image.imageId);
			return scoredImage
				? {
						...image,
						score: scoredImage.score,
						reasoning: scoredImage.reasoning,
						primarySignal: scoredImage.primarySignal,
					}
				: image;
		}),
		errors: [...errors, ...scoringErrors],
	};
}
