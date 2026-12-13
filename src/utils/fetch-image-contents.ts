export const fetchImageContents = async (url: string, signal?: AbortSignal) => {
	const response = signal ? await fetch(url, { signal }) : await fetch(url);
	if (response.ok === false) {
		throw Object.assign(new Error("Image download failed"), { statusCode: response.status });
	}
	const contentType = response.headers.get("Content-Type") || "";
	const buffer = await response.arrayBuffer();
	return { contentType, buffer };
};
