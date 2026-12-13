import { describe, expect, it, jest } from "@jest/globals";
import { createLocalImageStorage, isValidKey, MAX_IMAGE_BYTES } from "./storage";

const userId = "11111111-1111-4111-8111-111111111111";
const otherKey = "uploads/22222222-2222-4222-8222-222222222222/33333333-3333-4333-8333-333333333333";
const sha = "a".repeat(64);

function setup(overrides: Record<string, unknown> = {}) {
	const bucket = {
		createSignedUploadUrl: jest.fn(async (path: string) => ({
			data: { signedUrl: `https://proj.supabase.co/storage/v1/object/upload/sign/b/${path}?token=t`,
				path, token: "t" },
			error: null,
		})),
		createSignedUrl: jest.fn(async (path: string, ttl: number) => ({
			data: { signedUrl: `https://proj.supabase.co/sign/${path}?ttl=${ttl}` },
			error: null,
		})),
		download: jest.fn(async () => ({ data: new Blob([Buffer.from("png")], { type: "image/png" }),
			error: null })),
		upload: jest.fn(async () => ({ error: null })),
		remove: jest.fn(async () => ({ error: null })),
		...overrides,
	};
	const storage = createLocalImageStorage(
		{ publicApiUrl: new URL("http://127.0.0.1:4020"), bucket: "b", signedUrlTtlSeconds: 120 },
		bucket as never,
	);
	return { storage, bucket };
}

describe("local image storage", () => {
	it("issues a signed upload target and a stable, unsigned reference for it", async () => {
		const { storage, bucket } = setup();
		const target = await storage.createUploadTarget(userId);
		const key = (bucket.createSignedUploadUrl.mock.calls[0] as [string])[0];
		expect(key).toMatch(new RegExp(`^uploads/${userId}/[0-9a-f-]{36}$`));
		expect(target.presignedUrl).toContain("token=");
		expect(target.cdnUrl).toBe(`http://127.0.0.1:4020/local-images/${key}`);
		expect(target.cdnUrl).not.toMatch(/token|sign/);
		// No file extension: Funnybone's grid would otherwise request thumbnails that don't exist.
		expect(target.cdnUrl).not.toMatch(/\.[a-z]{3,4}$/);
	});

	it("parses only exact references to this local API", () => {
		const { storage } = setup();
		const content = `http://127.0.0.1:4020/local-images/content/${sha}`;
		expect(storage.keyFromReference(content)).toBe(`content/${sha}`);
		for (const value of [
			`http://localhost:4020/local-images/content/${sha}`,
			`http://127.0.0.1:4021/local-images/content/${sha}`,
			`${content}?x=1`,
			`http://user:pw@127.0.0.1:4020/local-images/content/${sha}`,
			`http://127.0.0.1:4020/local-images/content/${sha}?`,
			`${content}#x`,
			`http://127.0.0.1:4020/local-images/content/${"A".repeat(64)}`,
			"http://127.0.0.1:4020/local-images/content/../uploads/x",
			"http://127.0.0.1:4020/local-images/content%2F" + sha,
			`https://images.almostcrackd.ai/${sha}.jpg`,
			"not a url",
		]) {
			expect(storage.keyFromReference(value)).toBeNull();
		}
	});

	it("knows who owns an upload target", () => {
		const { storage } = setup();
		expect(storage.uploadOwner(otherKey)).toBe("22222222-2222-4222-8222-222222222222");
		expect(storage.uploadOwner(`content/${sha}`)).toBeNull();
	});

	it("signs reads for a short time and refuses invalid keys", async () => {
		const { storage, bucket } = setup();
		expect(await storage.signedReadUrl(`content/${sha}`)).toContain("ttl=120");
		await expect(storage.signedReadUrl("../../etc/passwd")).rejects.toMatchObject({ statusCode: 404 });
		expect(bucket.createSignedUrl).toHaveBeenCalledTimes(1);
	});

	it("downloads with a size limit", async () => {
		const big = { size: MAX_IMAGE_BYTES + 1, type: "image/png", arrayBuffer: async () => new ArrayBuffer(0) };
		const { storage } = setup({ download: jest.fn(async () => ({ data: big, error: null })) });
		await expect(storage.download(`content/${sha}`)).rejects.toMatchObject({ statusCode: 413 });
		const ok = setup().storage;
		expect((await ok.download(`content/${sha}`)).contentType).toBe("image/png");
	});

	it("stores content once and tolerates an existing object with the same hash", async () => {
		const { storage, bucket } = setup({
			upload: jest.fn(async () => ({ error: { message: "The resource already exists", statusCode: "409" } })),
		});
		await storage.putContent(`content/${sha}`, Buffer.from("x"), "image/png");
		expect(bucket.upload).toHaveBeenCalledWith(`content/${sha}`, Buffer.from("x"),
			expect.objectContaining({ upsert: false, contentType: "image/png" }));
		const failing = setup({ upload: jest.fn(async () => ({ error: { message: "boom" } })) }).storage;
		await expect(failing.putContent(`content/${sha}`, Buffer.from("x"), "image/png"))
			.rejects.toMatchObject({ statusCode: 502 });
		await expect(storage.putContent(otherKey, Buffer.from("x"), "image/png")).rejects.toThrow();
	});

	it("removes only temporary upload objects", async () => {
		const { storage, bucket } = setup();
		await storage.remove(`content/${sha}`);
		await storage.remove(otherKey);
		expect(bucket.remove).toHaveBeenCalledTimes(1);
		expect(bucket.remove).toHaveBeenCalledWith([otherKey]);
	});

	it("validates key shapes", () => {
		expect(isValidKey(`content/${sha}`)).toBe(true);
		expect(isValidKey(otherKey)).toBe(true);
		expect(isValidKey(`content/${sha}.jpg`)).toBe(false);
		expect(isValidKey(`uploads/${userId}`)).toBe(false);
	});
});
