import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import heicConvert from "heic-convert";
import { Resource } from "sst";

const s3Client = new S3Client({
	region: "us-east-1",
});

export const convertHeicToJpg = async (
	userId: string,
	imageId: string,
	buffer: ArrayBuffer,
): Promise<ArrayBuffer> => {
	const jpgBuffer = await heicConvert({
		buffer: new Uint8Array(buffer) as unknown as ArrayBufferLike,
		format: "JPEG",
		quality: 0.75,
	});

	const command = new PutObjectCommand({
		Bucket: Resource.ImagesBucket.name,
		Key: `${userId}/${imageId}.jpg`,
		ContentType: "image/jpeg",
		Body: Buffer.from(jpgBuffer),
	});

	await s3Client.send(command);
	return jpgBuffer;
};
