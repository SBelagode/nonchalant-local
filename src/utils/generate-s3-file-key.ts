import { isHeifContentType, normalizeContentType } from "~/utils/image-content-type";

export const generateS3FileKey = (
	imageId: string,
	contentType: string,
	userId: string,
	size?: string, //optional parameter for creating variants
) => {
	const normalizedContentType = normalizeContentType(contentType);
	const isHeif = isHeifContentType(normalizedContentType);
	const extension = isHeif ? "jpg" : normalizedContentType.split("/")[1];

	// if size is provided, append it to the filename
	const filename = size ? `${imageId}-${size}` : imageId;
	const key = `${userId}/${filename}.${extension}`;

	return key;
};
