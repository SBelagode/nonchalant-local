import { describe, expect, it } from "@jest/globals";
import { isGifContentType, isHeifContentType, normalizeContentType } from "./image-content-type";

describe("image-content-type", () => {
	it("normalizes case and strips parameters", () => {
		expect(normalizeContentType("Image/HEIC; charset=binary")).toBe("image/heic");
	});

	it("detects heic", () => {
		expect(isHeifContentType("image/heic")).toBe(true);
	});

	it("detects heif", () => {
		expect(isHeifContentType("image/heif")).toBe(true);
	});

	it("returns false for non-heif types", () => {
		expect(isHeifContentType("image/jpeg")).toBe(false);
	});

	it("detects gif", () => {
		expect(isGifContentType("image/gif; charset=binary")).toBe(true);
	});
});
