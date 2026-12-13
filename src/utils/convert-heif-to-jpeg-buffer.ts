import heicConvert from "heic-convert";

export const convertHeifToJpegBuffer = async (inputBuffer: Buffer): Promise<Buffer> => {
	const converted = await heicConvert({
		buffer: new Uint8Array(inputBuffer) as unknown as ArrayBufferLike,
		format: "JPEG",
		quality: 0.85,
	});

	return Buffer.from(converted);
};
