import { beforeEach, describe, expect, it, jest } from "@jest/globals";

type Event = { params: Record<string, string>; headers: Record<string, string>; redirect?: [string, number] };
let mockLocal = true;
const mockAuthenticate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockActive = jest.fn<(...args: unknown[]) => Promise<string | null>>();
const mockSignedRead = jest.fn<(key: string) => Promise<string>>();
let mockImage: Record<string, unknown> | null;

jest.mock("h3", () => ({
	defineEventHandler: (handler: unknown) => handler,
	createError: (input: { statusCode: number; message: string }) => Object.assign(new Error(input.message), input),
	getRouterParam: (event: Event, name: string) => event.params[name],
	setResponseHeader: (event: Event, name: string, value: string) => { event.headers[name] = value; },
	setResponseHeaders: (event: Event, headers: Record<string, string>) => Object.assign(event.headers, headers),
	sendRedirect: (event: Event, url: string, status: number) => { event.redirect = [url, status]; },
}));
jest.mock("~/local/config", () => ({
	isLocalMode: () => mockLocal,
	localConfig: () => ({ signedUrlTtlSeconds: 300 }),
}));
jest.mock("~/local/storage", () => ({
	localImageStorage: () => ({
		keyFromReference: (url: string) => (url.startsWith("http://127.0.0.1:4020/local-images/") ? "content/x" : null),
		signedReadUrl: (key: string) => mockSignedRead(key),
	}),
}));
jest.mock("~/utils/authenticate-request", () => ({ authenticateRequest: (...args: unknown[]) => mockAuthenticate(...args) }));
jest.mock("~/utils/caption-job-db", () => ({ createCaptionJobDb: () => ({}) }));
jest.mock("~/utils/caption-jobs", () => ({ findActiveCaptionJob: (...args: unknown[]) => mockActive(...args) }));
jest.mock("~/utils/request-db-context", () => ({
	createRequestDbContext: () => ({
		supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: mockImage, error: null }) }) }) }) },
	}),
}));

const userId = "11111111-1111-4111-8111-111111111111";
const imageId = "22222222-2222-4222-8222-222222222222";
const event = (params: Record<string, string>): Event => ({ params, headers: {} });
const state = async (params = { imageId }) => {
	const { default: handler } = await import("./pipeline/image-generation-state/[imageId].get");
	return (handler as (event: Event) => Promise<unknown>)(event(params));
};

describe("image generation state route", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockLocal = true;
		mockAuthenticate.mockResolvedValue({ type: "user", userId, token: "jwt" });
		mockActive.mockResolvedValue(null);
		mockImage = { id: imageId, url: "http://127.0.0.1:4020/local-images/content/x", profile_id: userId,
			is_common_use: false };
	});

	it("advertises context snapshots and reports whether a job is active", async () => {
		expect(await state()).toEqual({ supportsContextSnapshots: true, activeJob: false });
		mockActive.mockResolvedValue("job-1");
		expect(await state()).toEqual({ supportsContextSnapshots: true, activeJob: true });
		expect(mockActive).toHaveBeenCalledWith({}, expect.objectContaining({ userId }), [imageId]);
	});

	it("refuses other users' images, shared images and images outside local storage", async () => {
		for (const change of [{ profile_id: "someone-else" }, { is_common_use: true },
			{ url: "https://images.almostcrackd.ai/x.jpg" }]) {
			mockImage = { ...mockImage, ...change };
			await expect(state()).rejects.toMatchObject({ statusCode: 403 });
			mockImage = { id: imageId, url: "http://127.0.0.1:4020/local-images/content/x", profile_id: userId,
				is_common_use: false };
		}
		mockImage = null;
		await expect(state()).rejects.toMatchObject({ statusCode: 403 });
	});

	it("refuses machine tokens, bad IDs and non-local mode", async () => {
		await expect(state({ imageId: "nope" })).rejects.toMatchObject({ statusCode: 400 });
		mockAuthenticate.mockResolvedValue({ type: "machine", clientId: "c" });
		await expect(state()).rejects.toMatchObject({ statusCode: 403 });
		mockLocal = false;
		await expect(state()).rejects.toMatchObject({ statusCode: 404 });
	});
});
