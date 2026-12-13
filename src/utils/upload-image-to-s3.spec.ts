import type { PutObjectCommand } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

//mocks send function
const mockSend = jest.fn<(command: PutObjectCommand) => Promise<void>>();

//mocks S3Client that uses put object command
jest.mock("@aws-sdk/client-s3", () => ({
	S3Client: jest.fn(() => ({ send: mockSend })),
	PutObjectCommand: jest.fn((params) => params),
}));

//mocks SST resource
jest.mock("sst", () => ({
	Resource: {
		ImagesBucket: {
			name: "test-images-bucket",
		},
	},
}));

//adds type augmentation to tell TypeScript ImagesBucket exists
declare module "sst" {
	export interface Resource {
		ImagesBucket: {
			name: string;
		};
	}
}

import { uploadImageToS3 } from "./upload-image-to-s3";

describe("Happy path + error cases", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("Happy path: should upload image to S3", async () => {
		const key = "test-image.jpg";
		const contentType = "image/jpeg";
		const body = Buffer.from("test-image-content");

		await uploadImageToS3(key, contentType, body);
		expect(mockSend).toHaveBeenCalledWith(
			expect.objectContaining({
				Bucket: "test-images-bucket",
			}),
		);
	});
	it("error if service fails", () => {
		const key = "test-image.jpg";
		const contentType = "image/jpeg";
		const body = Buffer.from("test-image-content");

		mockSend.mockRejectedValueOnce(new Error("Upload failed"));
		expect(uploadImageToS3(key, contentType, body)).rejects.toThrow("Upload failed");
	});
});
