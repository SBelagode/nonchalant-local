import { describe, expect, it } from "@jest/globals";

import { generateS3FileKey } from "./generate-s3-file-key";

describe("Generate S3 File Key - Happy Path, HEIC conversion, size appending", () => {
	it("should generate valid S3 file key for JPEG", () => {
		const key = generateS3FileKey("123", "image/jpeg", "user123");
		expect(key).toBe("user123/123.jpeg");
	});

	it("should generate valid S3 file key for PNG", () => {
		const key = generateS3FileKey("456", "image/png", "user356");
		expect(key).toBe("user356/456.png");
	});

	it("should convert HEIC to JPG extension", () => {
		const key = generateS3FileKey("789", "image/heic", "user289");
		expect(key).toBe("user289/789.jpg");
	});

	it("should convert HEIF to JPG extension", () => {
		const key = generateS3FileKey("789", "image/heif", "user289");
		expect(key).toBe("user289/789.jpg");
	});

	it("should handle HEIC in uppercase", () => {
		const key = generateS3FileKey("789", "image/HEIC", "user739");
		expect(key).toBe("user739/789.jpg");
	});

	it("should handle content-type params", () => {
		const key = generateS3FileKey("789", "image/heic; charset=binary", "user739");
		expect(key).toBe("user739/789.jpg");
	});

	it("should append size when provided", () => {
		const key = generateS3FileKey("123", "image/jpeg", "user33", "thumbnail");
		expect(key).toBe("user33/123-thumbnail.jpeg");
	});

	it("should append size with HEIC conversion", () => {
		const key = generateS3FileKey("456", "image/heic", "user456", "large");
		expect(key).toBe("user456/456-large.jpg");
	});

	it("passing in empty string for id", () => {
		const key = generateS3FileKey("", "image/heic", "user456", "large");
		expect(key).toBe("user456/-large.jpg");
	});

	it("passing in empty string for image type", () => {
		const key = generateS3FileKey("456", "", "user456", "large");
		expect(key).toBe("user456/456-large.undefined");
	});

	it("passing in empty string for user id", () => {
		const key = generateS3FileKey("456", "image/heic", "", "large");
		expect(key).toBe("/456-large.jpg");
	});
});

describe("Empty Strings Passed In - Edge Cases", () => {
	it("passing in empty string for id", () => {
		const key = generateS3FileKey("", "image/heic", "user456", "large");
		expect(key).toBe("user456/-large.jpg");
	});

	it("passing in empty string for image type", () => {
		const key = generateS3FileKey("456", "", "user456", "large");
		expect(key).toBe("user456/456-large.undefined");
	});

	it("passing in empty string for user id", () => {
		const key = generateS3FileKey("456", "image/heic", "", "large");
		expect(key).toBe("/456-large.jpg");
	});
});
