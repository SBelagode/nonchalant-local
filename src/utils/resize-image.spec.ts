import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockSharp = jest.fn();

jest.mock("sharp", () => ({
	__esModule: true,
	default: mockSharp,
}));

describe("resizeImage", () => {
	beforeEach(() => {
		jest.resetAllMocks();
	});

	it("keeps gif output for gif input", async () => {
		const sourceGif = Buffer.from("gif-source");
		const resizedGif = Buffer.from("resized-gif");
		const mockGif = jest.fn().mockReturnValue({
			toBuffer: () => Promise.resolve(resizedGif),
		});
		const mockResize = jest.fn().mockReturnValue({
			gif: mockGif,
		});

		mockSharp.mockReturnValue({
			resize: mockResize,
		});

		const { resizeImage } = await import("./resize-image");
		const result = await resizeImage(sourceGif, 100, "image/gif");

		expect(mockSharp).toHaveBeenCalledWith(sourceGif, { animated: true });
		expect(mockResize).toHaveBeenCalledWith(100, null, {
			withoutEnlargement: true,
			fit: "inside",
			position: "center",
		});
		expect(mockGif).toHaveBeenCalledTimes(1);
		expect(result).toEqual(resizedGif);
	});
});
