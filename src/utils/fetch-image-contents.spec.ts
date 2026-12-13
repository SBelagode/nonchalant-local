import { beforeEach, describe, expect, it, jest } from "@jest/globals";

global.fetch = jest.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();

import { fetchImageContents } from "./fetch-image-contents";

describe("fetchImageContents", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("Happy path: should fetch image and return content type and buffer", async () => {
		const mockArrayBuffer = new ArrayBuffer(100);
		const mockResponse = {
			headers: {
				get: jest.fn((header: string) => (header === "Content-Type" ? "image/jpeg" : null)),
			},
			arrayBuffer: jest.fn<() => Promise<ArrayBuffer>>().mockResolvedValue(mockArrayBuffer),
		} as unknown as Response;

		(global.fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce(mockResponse);

		const result = await fetchImageContents("https://example.com/photo.jpg");

		expect(global.fetch).toHaveBeenCalledWith("https://example.com/photo.jpg");
		expect(result.contentType).toBe("image/jpeg");
		expect(result.buffer).toBe(mockArrayBuffer);
	});

	it("Missing Content-Type header", async () => {
		const mockArrayBuffer = new ArrayBuffer(100);
		const mockResponse = {
			headers: {
				get: jest.fn(() => null),
			},
			arrayBuffer: jest.fn<() => Promise<ArrayBuffer>>().mockResolvedValue(mockArrayBuffer),
		} as unknown as Response;

		(global.fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce(mockResponse);

		const result = await fetchImageContents("https://example.com/photo.jpg");

		expect(result.contentType).toBe("");
		expect(result.buffer).toBe(mockArrayBuffer);
	});

	it("Different content types", async () => {
		const mockArrayBuffer = new ArrayBuffer(200);
		const mockResponse = {
			headers: {
				get: jest.fn((header: string) => (header === "Content-Type" ? "image/png" : null)),
			},
			arrayBuffer: jest.fn<() => Promise<ArrayBuffer>>().mockResolvedValue(mockArrayBuffer),
		} as unknown as Response;

		(global.fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce(mockResponse);

		const result = await fetchImageContents("https://example.com/photo.png");

		expect(result.contentType).toBe("image/png");
	});

	it("Fetch fails --> Network error", async () => {
		(global.fetch as jest.MockedFunction<typeof fetch>).mockRejectedValueOnce(
			new Error("Network error"),
		);

		await expect(fetchImageContents("https://example.com/photo.jpg")).rejects.toThrow(
			"Network error",
		);
	});

	it.each([404, 429, 503, 504])("preserves HTTP %s for the job retry policy", async (status) => {
		(global.fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce(
			new Response("error", { status }),
		);
		await expect(fetchImageContents("https://example.com/photo.jpg")).rejects.toMatchObject({
			statusCode: status,
		});
	});

	it("passes the worker download deadline to fetch", async () => {
		const controller = new AbortController();
		(global.fetch as jest.MockedFunction<typeof fetch>).mockResolvedValueOnce(
			new Response("image", { headers: { "Content-Type": "image/jpeg" } }),
		);
		await fetchImageContents("https://example.com/photo.jpg", controller.signal);
		expect(global.fetch).toHaveBeenCalledWith("https://example.com/photo.jpg", {
			signal: controller.signal,
		});
	});
});
