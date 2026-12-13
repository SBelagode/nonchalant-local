import {
	isGifContentType,
	isHeifContentType,
	normalizeContentType,
} from "~/utils/image-content-type";

export const resizeImage = async (
	buffer: Buffer,
	width: number,
	contentType: string,
): Promise<Buffer> => {
	try {
		const sharp = (await import("sharp")).default;
		const normalizedContentType = normalizeContentType(contentType);

		if (isGifContentType(normalizedContentType)) {
			return await sharp(buffer, { animated: true })
				.resize(width, null, { withoutEnlargement: true, fit: "inside", position: "center" })
				.gif()
				.toBuffer();
		}

		let sharpInstance = sharp(buffer)
			.rotate()
			.resize(width, null, { withoutEnlargement: true, fit: "inside", position: "center" });

		// Handle different content types
		if (isHeifContentType(normalizedContentType)) {
			// Convert HEIC/HEIF to JPEG
			sharpInstance = sharpInstance.jpeg({ quality: 85 });
		} else if (normalizedContentType.includes("png")) {
			// Maintain PNG format for transparency
			sharpInstance = sharpInstance.png({ quality: 85 });
		} else if (normalizedContentType.includes("webp")) {
			// Maintain WebP format
			sharpInstance = sharpInstance.webp({ quality: 85 });
		} else {
			// Default to JPEG for other formats
			sharpInstance = sharpInstance.jpeg({ quality: 85 });
		}

		const resizedBuffer = await sharpInstance.toBuffer();
		return resizedBuffer;
	} catch (error: unknown) {
		const message = (error as Error | undefined)?.message;
		const isModuleNotFound =
			typeof message === "string" && /Cannot find module 'sharp'|sharp/.test(message);
		if (isModuleNotFound) {
			throw new Error(
				"Image resizing is unavailable: sharp is not installed in local dev. " +
					'Install "sharp" or run in the AWS Lambda environment ' +
					"where the sharp layer is provided.",
			);
		}
		console.error("Error resizing image:", error);
		const fallbackMessage = (error as Error | undefined)?.message || "Unknown error";
		throw new Error(`Failed to resize image: ${fallbackMessage}`);
	}
};
