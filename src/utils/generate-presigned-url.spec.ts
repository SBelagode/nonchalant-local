import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockS3Client = jest.fn(() => ({ client: "s3-client" }));
const mockPutObjectCommand = jest.fn((input) => ({ commandInput: input }));
const mockGetSignedUrl = jest.fn();

jest.mock("@aws-sdk/client-s3", () => ({
	S3Client: function (this: unknown, args: unknown) {
		return mockS3Client(args);
	},
	PutObjectCommand: function (this: unknown, args: unknown) {
		return mockPutObjectCommand(args);
	},
}));

jest.mock("@aws-sdk/s3-request-presigner", () => ({
	getSignedUrl: (...args: unknown[]) => mockGetSignedUrl(...args),
}));

jest.mock("sst", () => ({
	Resource: {
		PresignedUrlUploadsBucket: {
			name: "presigned-uploads-bucket",
		},
	},
}));

import { generatePresignedUrl } from "./generate-presigned-url";

describe("generatePresignedUrl", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockS3Client.mockReturnValue({ client: "s3-client" });
		mockPutObjectCommand.mockImplementation((input) => ({ commandInput: input }));
		mockGetSignedUrl.mockResolvedValue("https://signed-url.example.com");
	});

	it("creates a put object command and returns a signed URL", async () => {
		const result = await generatePresignedUrl("some/key.jpg", "image/jpeg");

		expect(mockPutObjectCommand).toHaveBeenCalledWith({
			Bucket: "presigned-uploads-bucket",
			Key: "some/key.jpg",
			ContentType: "image/jpeg",
		});
		expect(mockGetSignedUrl).toHaveBeenCalledWith(
			{ client: "s3-client" },
			{ commandInput: expect.any(Object) },
			{ expiresIn: 3600 },
		);
		expect(result).toBe("https://signed-url.example.com");
	});
});
