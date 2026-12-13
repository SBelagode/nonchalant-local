export async function getImageId(event) {
	const { imageId } = getQuery(event);
	if (imageId && typeof imageId === "string") {
		return imageId;
	}
}
