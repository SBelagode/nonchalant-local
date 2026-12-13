import { beforeAll, describe, expect, it, jest } from "@jest/globals";

// ts-jest here runs without esModuleInterop; expose the real sharp as its default export.
jest.mock("sharp", () => {
	const actual = jest.requireActual("sharp");
	return { __esModule: true, default: actual };
});
import sharp from "sharp";
import { findOwnImageByContent, localModelImage, localPresign, localUploadImageFromUrl, sha256 }
	from "./image-upload";
import { createLocalImageStorage } from "./storage";

const userId = "11111111-1111-4111-8111-111111111111";
const otherUser = "22222222-2222-4222-8222-222222222222";
let png: Buffer;
beforeAll(async () => {
	// A real image with EXIF data, so metadata stripping is exercised.
	png = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#f00" } })
		.withExif({ IFD0: { Copyright: "private-camera-owner" } })
		.jpeg()
		.toBuffer();
});

function setup({ existing = null as { id: string; url: string } | null, upload = png } = {}) {
	const objects = new Map<string, { body: Buffer; type: string }>();
	const bucket = {
		createSignedUploadUrl: jest.fn(async (path: string) => ({
			data: { signedUrl: `https://p.supabase.co/upload/${path}?token=t`, path, token: "t" }, error: null })),
		createSignedUrl: jest.fn(async () => ({ data: { signedUrl: "https://p.supabase.co/s" }, error: null })),
		download: jest.fn(async (path: string) => {
			if (path.startsWith("uploads/")) return { data: new Blob([upload], { type: "image/png" }), error: null };
			const object = objects.get(path);
			return object ? { data: new Blob([object.body], { type: object.type }), error: null }
				: { data: null, error: { message: "not found" } };
		}),
		upload: jest.fn(async (path: string, body: Buffer, options: { contentType: string }) => {
			objects.set(path, { body, type: options.contentType });
			return { error: null };
		}),
		remove: jest.fn(async () => ({ error: null })),
	};
	const storage = createLocalImageStorage(
		{ publicApiUrl: new URL("http://127.0.0.1:4020"), bucket: "b", signedUrlTtlSeconds: 300 },
		bucket as never,
	);
	const filters: unknown[][] = [];
	const query: Record<string, unknown> = {};
	for (const name of ["select", "eq", "not", "order", "limit"]) {
		query[name] = (...args: unknown[]) => { filters.push([name, ...args]); return query; };
	}
	query.maybeSingle = async () => ({ data: existing, error: null });
	const context = { type: "user", userId, supabase: { from: () => query } } as never;
	const insertImage = jest.fn(async (_context: unknown, id: string, key: string) =>
		({ id, url: storage.referenceUrl(key) }));
	const fetchExternal = jest.fn(async () => ({ contentType: "image/png", buffer: upload }));
	const deps = { storage, config: { allowedImageHosts: new Set<string>(), dedupe: "per-user" as const },
		insertImage: insertImage as never, fetchExternal: fetchExternal as never };
	return { storage, bucket, objects, context, deps, insertImage, fetchExternal, filters };
}

const uploadRef = (owner = userId) =>
	`http://127.0.0.1:4020/local-images/uploads/${owner}/33333333-3333-4333-8333-333333333333`;

describe("local image upload", () => {
	it("stores a new upload by content hash, strips metadata and saves a stable URL", async () => {
		const { context, deps, objects, insertImage, bucket } = setup();
		const result = await localUploadImageFromUrl(context, { imageUrl: uploadRef() }, deps);
		const key = `content/${sha256(png)}`;
		expect(result).toMatchObject({ created: true, reused: false,
			imageUrl: `http://127.0.0.1:4020/local-images/${key}` });
		expect(insertImage).toHaveBeenCalledWith(context, result.imageId, key, false);
		const stored = objects.get(key);
		expect(stored?.type).toBe("image/jpeg");
		expect(stored?.body.includes(Buffer.from("private-camera-owner"))).toBe(false);
		expect((await sharp(stored?.body).metadata()).exif).toBeUndefined();
		expect(bucket.remove).toHaveBeenCalledWith([uploadRef().split("/local-images/")[1]]);
	});

	it("reuses the caller's own image for identical bytes, without storing again", async () => {
		const existing = { id: "44444444-4444-4444-8444-444444444444", url: "http://127.0.0.1:4020/x" };
		const { context, deps, bucket, insertImage, filters } = setup({ existing });
		const result = await localUploadImageFromUrl(context, { imageUrl: uploadRef() }, deps);
		expect(result).toMatchObject({ imageId: existing.id, reused: true, created: false });
		expect(bucket.upload).not.toHaveBeenCalled();
		expect(insertImage).not.toHaveBeenCalled();
		// Only the caller's own, unshared, unpublished images are candidates.
		expect(filters).toEqual(expect.arrayContaining([
			["eq", "profile_id", userId],
			["not", "is_common_use", "is", true],
			["not", "is_public", "is", true],
		]));
	});

	it("skips duplicate detection when it is turned off", async () => {
		const { context, deps } = setup({ existing: { id: "x", url: "y" } });
		const off = { ...deps, config: { ...deps.config, dedupe: "off" as const } };
		expect(await findOwnImageByContent(context, `content/${"a".repeat(64)}`, off)).toBeNull();
	});

	it("refuses another user's upload target", async () => {
		const { context, deps, bucket } = setup();
		await expect(localUploadImageFromUrl(context, { imageUrl: uploadRef(otherUser) }, deps))
			.rejects.toMatchObject({ statusCode: 403 });
		expect(bucket.download).not.toHaveBeenCalled();
	});

	it("does not copy stored content by reference", async () => {
		const { context, deps } = setup();
		const contentRef = `http://127.0.0.1:4020/local-images/content/${"b".repeat(64)}`;
		await expect(localUploadImageFromUrl(context, { imageUrl: contentRef }, deps))
			.rejects.toMatchObject({ statusCode: 403 });
	});

	it("uses the guarded fetch for any other URL", async () => {
		const { context, deps, fetchExternal } = setup();
		await localUploadImageFromUrl(context, { imageUrl: "https://images.example.com/a.png" }, deps);
		expect(fetchExternal).toHaveBeenCalledWith("https://images.example.com/a.png",
			{ allowedHosts: deps.config.allowedImageHosts });
	});

	it("checks the bytes, not the declared type", async () => {
		const { context, deps, insertImage } = setup({ upload: Buffer.from("<svg onload=alert(1)>") });
		await expect(localUploadImageFromUrl(context, { imageUrl: uploadRef() }, deps))
			.rejects.toMatchObject({ statusCode: 400 });
		expect(insertImage).not.toHaveBeenCalled();
	});

	it("refuses shared uploads, machine callers and hash mismatches", async () => {
		const { context, deps } = setup();
		await expect(localUploadImageFromUrl(context, { imageUrl: uploadRef(), isCommonUse: true }, deps))
			.rejects.toMatchObject({ statusCode: 403 });
		await expect(localUploadImageFromUrl({ type: "machine" } as never, { imageUrl: uploadRef() }, deps))
			.rejects.toMatchObject({ statusCode: 403 });
		await expect(localUploadImageFromUrl(context, { imageUrl: uploadRef(), sha256: "0".repeat(64) }, deps))
			.rejects.toMatchObject({ statusCode: 400 });
		await expect(localUploadImageFromUrl(context, { imageUrl: 42 }, deps))
			.rejects.toMatchObject({ statusCode: 400 });
	});

	it("presigns for the caller, or returns their existing image for a known hash", async () => {
		const { context, deps } = setup();
		const target = await localPresign(context, {}, deps);
		expect(target).toMatchObject({ cdnUrl: expect.stringContaining(`/uploads/${userId}/`) });
		await expect(localPresign(context, { isCommonUse: true }, deps)).rejects.toMatchObject({ statusCode: 403 });
		await expect(localPresign(context, { sha256: "nope" }, deps)).rejects.toMatchObject({ statusCode: 400 });
		const existing = { id: "e", url: "u" };
		const reused = setup({ existing });
		expect(await localPresign(reused.context, { sha256: "C".repeat(64) }, reused.deps))
			.toEqual({ image: existing, reused: true });
	});

	it("gives model steps image bytes from local storage and refuses anything else", async () => {
		const { storage, objects } = setup();
		const key = `content/${"c".repeat(64)}`;
		objects.set(key, { body: png, type: "image/jpeg" });
		const part = await localModelImage(storage.referenceUrl(key), storage);
		expect(part.mimeType).toBe("image/jpeg");
		expect(Buffer.from(part.image).equals(png)).toBe(true);
		await expect(localModelImage("https://images.almostcrackd.ai/x.jpg", storage))
			.rejects.toMatchObject({ statusCode: 400 });
	});
});
