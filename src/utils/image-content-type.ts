export const normalizeContentType = (contentType: string): string => {
	return contentType.trim().toLowerCase().split(";")[0];
};

export const isHeifContentType = (contentType: string): boolean => {
	const normalized = normalizeContentType(contentType);
	return normalized === "image/heic" || normalized === "image/heif";
};

export const isGifContentType = (contentType: string): boolean => {
	return normalizeContentType(contentType) === "image/gif";
};
