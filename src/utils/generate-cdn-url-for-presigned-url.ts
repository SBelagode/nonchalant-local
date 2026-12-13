export const generateCdnUrlForPresignedUrl = (key: string) => {
	const url = `https://presigned-url-uploads.${process.env.BASE_DOMAIN}/${key}`;

	return url;
};
