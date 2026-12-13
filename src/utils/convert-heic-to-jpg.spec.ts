import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockHeicConvert = jest.fn();
const mockS3Send = jest.fn();
const mockS3Client = jest.fn(() => ({ send: mockS3Send }));
const mockPutObjectCommand = jest.fn((input) => ({ commandInput: input }));

jest.mock("heic-convert", () => ({
	__esModule: true,
	default: (args: unknown) => mockHeicConvert(args),
}));

jest.mock("@aws-sdk/client-s3", () => ({
	S3Client: function (this: unknown, args: unknown) {
		return mockS3Client(args);
	},
	PutObjectCommand: function (this: unknown, args: unknown) {
		return mockPutObjectCommand(args);
	},
}));

jest.mock("sst", () => ({
	Resource: {
		ImagesBucket: {
			name: "images-bucket",
		},
	},
}));

import { convertHeicToJpg } from "./convert-heic-to-jpg";

describe("convertHeicToJpg", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockS3Client.mockReturnValue({ send: mockS3Send });
		mockPutObjectCommand.mockImplementation((input) => ({ commandInput: input }));
		mockS3Send.mockResolvedValue(undefined);
	});

	it("converts HEIC buffer to JPEG and uploads it to S3", async () => {
		const sourceBuffer = new Uint8Array([1, 2, 3, 4]).buffer;
		const convertedJpgBuffer = new Uint8Array([9, 8, 7]).buffer;
		mockHeicConvert.mockResolvedValue(convertedJpgBuffer);

		const result = await convertHeicToJpg("user-1", "image-1", sourceBuffer);

		expect(mockHeicConvert).toHaveBeenCalledWith({
			buffer: expect.any(Uint8Array),
			format: "JPEG",
			quality: 0.75,
		});
		expect(mockPutObjectCommand).toHaveBeenCalledWith({
			Bucket: "images-bucket",
			Key: "user-1/image-1.jpg",
			ContentType: "image/jpeg",
			Body: Buffer.from(convertedJpgBuffer),
		});
		expect(mockS3Send).toHaveBeenCalledWith({ commandInput: expect.any(Object) });
		expect(result).toBe(convertedJpgBuffer);
	});
});
