import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockHeicConvert = jest.fn();

jest.mock("heic-convert", () => ({
	__esModule: true,
	default: mockHeicConvert,
}));

import { convertHeifToJpegBuffer } from "./convert-heif-to-jpeg-buffer";

describe("convertHeifToJpegBuffer", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("converts buffer to jpeg buffer", async () => {
		mockHeicConvert.mockResolvedValueOnce(Uint8Array.from([1, 2, 3]));

		const result = await convertHeifToJpegBuffer(Buffer.from([9, 8, 7]));

		expect(mockHeicConvert).toHaveBeenCalledWith(
			expect.objectContaining({
				format: "JPEG",
				quality: 0.85,
			}),
		);
		expect(result).toEqual(Buffer.from([1, 2, 3]));
	});
});
