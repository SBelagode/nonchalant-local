import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Resource } from "sst";

const s3Client = new S3Client({
	region: "us-east-1",
});

export const uploadImageToS3 = async (key: string, contentType: string, body: Buffer) => {
	const command = new PutObjectCommand({
		Bucket: Resource.ImagesBucket.name,
		Key: key,
		Body: body,
		ContentType: contentType,
	});
	await s3Client.send(command);
};
