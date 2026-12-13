const getMimeType = (base64: string) => {
	const match = base64.match(/^data:(image\/[a-zA-Z]+);base64,/);
	if (match) {
		return match[1];
	}
	try {
		const base64Data = base64.replace(/^data:image\/[a-zA-Z]+;base64,/, "");
		const buffer = Buffer.from(base64Data, "base64");
		const magicNumbers = buffer.subarray(0, 4).toString("hex").toUpperCase();
		const mimeTypes: { [key: string]: string } = {
			"89504E47": "image/png",
			FFD8FFDB: "image/jpeg",
			FFD8FFE0: "image/jpeg",
			FFD8FFE1: "image/jpeg",
			"47494638": "image/gif",
			"52494646": "image/webp",
			"66747970": "image/heic",
		};
		return mimeTypes[magicNumbers] || null;
	} catch (error) {
		console.error("Error detecting MIME type:", error);
		throw error;
	}
};

export const normalizeImage = async (imageData: {
	contentType: string;
	image: string | Uint8Array | Buffer | ArrayBuffer | URL;
}) => {
	const { image, contentType } = imageData;
	let base64: string;
	if (typeof image === "string") {
		base64 = Buffer.from(image, "base64").toString("base64");
	} else if (image instanceof ArrayBuffer) {
		base64 = Buffer.from(new Uint8Array(image)).toString("base64");
	} else if (image instanceof Uint8Array || image instanceof Buffer) {
		base64 = image.toString("base64");
	} else if (image instanceof URL) {
		const response = await fetch(image.toString());
		const arrayBuffer = await response.arrayBuffer();
		base64 = Buffer.from(new Uint8Array(arrayBuffer)).toString("base64");
	} else {
		throw new Error("Unsupported image type");
	}

	const mimeType = contentType || getMimeType(base64);

	return {
		base64,
		mimeType,
	};
};
