import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { getImageId } from "./get-image-id";

const mockGetQuery = jest.fn();
(globalThis as unknown as { getQuery: typeof mockGetQuery }).getQuery = mockGetQuery;

describe("getImageId", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("returns imageId when query includes a non-empty string imageId", async () => {
		mockGetQuery.mockReturnValue({ imageId: "image-123" });

		await expect(getImageId({})).resolves.toBe("image-123");
	});

	it("returns undefined when query imageId is not a string", async () => {
		mockGetQuery.mockReturnValue({ imageId: 123 });

		await expect(getImageId({})).resolves.toBeUndefined();
	});

	it("returns undefined when query imageId is an empty string", async () => {
		mockGetQuery.mockReturnValue({ imageId: "" });

		await expect(getImageId({})).resolves.toBeUndefined();
	});
});
