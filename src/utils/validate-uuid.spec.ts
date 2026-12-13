import { describe, expect, it } from "@jest/globals";
import { validateUuid } from "./validate-uuid";

describe("validateUuid", () => {
	it("returns cleaned UUID when valid v4 UUID is wrapped in quotes", async () => {
		await expect(validateUuid("'123e4567-e89b-42d3-a456-426614174000'")).resolves.toBe(
			"123e4567-e89b-42d3-a456-426614174000",
		);
	});

	it("throws when value is not a valid UUID", async () => {
		await expect(validateUuid("not-a-uuid")).rejects.toThrow("String not a valid UUID: not-a-uuid");
	});

	it("throws when UUID is not version 4", async () => {
		await expect(validateUuid("6ba7b810-9dad-11d1-80b4-00c04fd430c8")).rejects.toThrow(
			"String not a valid UUID: 6ba7b810-9dad-11d1-80b4-00c04fd430c8",
		);
	});
});
