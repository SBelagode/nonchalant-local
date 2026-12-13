import { describe, expect, it } from "@jest/globals";
import { stripBearer } from "./strip-bearer";

describe("stripBearer", () => {
	it('should remove "Bearer " prefix from token', async () => {
		const token = "Bearer abc123";
		const result = await stripBearer(token);
		expect(result).toBe("abc123");
	});

	it("should remove prefix case-insensitively", async () => {
		const token = "bearer XYZ789";
		const result = await stripBearer(token);
		expect(result).toBe("XYZ789");
	});

	it("should return string unchanged if no prefix present", async () => {
		const token = "noPrefixToken";
		const result = await stripBearer(token);
		expect(result).toBe("noPrefixToken");
	});
});
