import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Resource } from "sst";

const s3Client = new S3Client({
	region: "us-east-1",
});

export const generatePresignedUrl = async (key: string, contentType: string) => {
	const command = new PutObjectCommand({
		Bucket: Resource.PresignedUrlUploadsBucket.name,
		Key: key,
		ContentType: contentType,
	});

	const signedUrl = await getSignedUrl(s3Client, command, { expiresIn: 3600 });

	return signedUrl;
};
