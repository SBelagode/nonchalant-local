import { describe, expect, it } from "@jest/globals";
import { generateCdnUrlForPresignedUrl } from "./generate-cdn-url-for-presigned-url";

describe("generateCdnUrlForPresignedUrl", () => {
	it("builds a CDN URL from key and BASE_DOMAIN", () => {
		process.env.BASE_DOMAIN = "almostcrackd.ai";

		const result = generateCdnUrlForPresignedUrl("uploads/image-1.jpg");

		expect(result).toBe("https://presigned-url-uploads.almostcrackd.ai/uploads/image-1.jpg");
	});
});
