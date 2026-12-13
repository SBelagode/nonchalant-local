// LOCAL DEVELOPMENT ONLY. The upload half of the pipeline, backed by Supabase Storage.
// It mirrors the original flow (download, verify, strip metadata, store once per content
// hash, reuse the caller's existing image for identical bytes), but uses local storage
// instead of the course S3 buckets and hash RPCs, which only accept the course image hosts.
import { createHash } from "node:crypto";
import { createError } from "h3";
import sharp from "sharp";
import { v4 as uuidv4 } from "uuid";
import { convertHeifToJpegBuffer } from "~/utils/convert-heif-to-jpeg-buffer";
import { insertImageForContext } from "~/utils/insert-image";
import type { RequestDbContext } from "~/utils/request-db-context";
import { localConfig, type LocalConfig } from "./config";
import { fetchExternalImage } from "./safe-fetch";
import { type LocalImageStorage, localImageStorage } from "./storage";

const formats: Record<string, string> = {
	jpeg: "image/jpeg",
	png: "image/png",
	webp: "image/webp",
	gif: "image/gif",
	heif: "image/heic",
};

type Deps = {
	storage: LocalImageStorage;
	config: Pick<LocalConfig, "allowedImageHosts" | "dedupe">;
	fetchExternal?: typeof fetchExternalImage;
	insertImage?: typeof insertImageForContext;
};
const defaults = (): Deps => ({ storage: localImageStorage(), config: localConfig() });

export const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function requireUser(context: RequestDbContext) {
	if (context.type !== "user") {
		throw createError({ statusCode: 403, message: "Local mode accepts signed-in users only" });
	}
	return context.userId;
}

// The browser's Content-Type is not trusted: the bytes must decode as a supported image.
async function detectImageType(buffer: Buffer) {
	try {
		const { format } = await sharp(buffer, { animated: true }).metadata();
		const type = format ? formats[format] : undefined;
		if (type) return type;
	} catch {}
	throw createError({ statusCode: 400, message: "The file is not a supported image" });
}

async function sanitize(buffer: Buffer, type: string) {
	if (type === "image/heic") {
		return { bytes: await sharp(await convertHeifToJpegBuffer(buffer)).rotate().toBuffer(),
			type: "image/jpeg" };
	}
	if (type === "image/gif") {
		return { bytes: await sharp(buffer, { animated: true }).gif().toBuffer(), type };
	}
	// Re-encoding drops EXIF, GPS and other metadata, like the original pipeline.
	return { bytes: await sharp(buffer).rotate().toBuffer(), type };
}

// The caller's own, unshared, unpublished image with these bytes, read with the caller's JWT.
export async function findOwnImageByContent(
	context: RequestDbContext,
	key: string,
	deps: Pick<Deps, "storage" | "config"> = defaults(),
) {
	if (deps.config.dedupe === "off") return null;
	const userId = requireUser(context);
	const { data, error } = await context.supabase
		.from("images")
		.select("id,url")
		.eq("url", deps.storage.referenceUrl(key))
		.eq("profile_id", userId)
		.not("is_common_use", "is", true)
		.not("is_public", "is", true)
		.order("created_datetime_utc", { ascending: true })
		.limit(1)
		.maybeSingle();
	if (error) throw error;
	return data;
}

export async function localPresign(
	context: RequestDbContext,
	{ sha256: expected, isCommonUse }: { sha256?: string; isCommonUse?: boolean },
	deps: Deps = defaults(),
) {
	const userId = requireUser(context);
	if (isCommonUse === true) throw createError({ statusCode: 403, message: "Shared uploads are disabled" });
	if (expected !== undefined) {
		if (typeof expected !== "string" || !/^[0-9a-f]{64}$/i.test(expected)) {
			throw createError({ statusCode: 400, message: "Invalid image SHA-256 hash" });
		}
		const image = await findOwnImageByContent(
			context,
			deps.storage.contentKey(expected.toLowerCase()),
			deps,
		);
		if (image) return { image, reused: true };
	}
	return deps.storage.createUploadTarget(userId);
}

async function readSource(context: RequestDbContext, imageUrl: unknown, deps: Deps) {
	const userId = requireUser(context);
	if (typeof imageUrl !== "string") {
		throw createError({ statusCode: 400, message: "Missing imageUrl in POST body" });
	}
	const key = deps.storage.keyFromReference(imageUrl);
	if (key) {
		// Only the caller's own upload target can be ingested; stored content cannot be copied.
		if (deps.storage.uploadOwner(key) !== userId) {
			throw createError({ statusCode: 403, message: "This upload belongs to another user" });
		}
		return { ...(await deps.storage.download(key)), uploadKey: key };
	}
	const fetchExternal = deps.fetchExternal ?? fetchExternalImage;
	return { ...(await fetchExternal(imageUrl, { allowedHosts: deps.config.allowedImageHosts })),
		uploadKey: null };
}

export async function localUploadImageFromUrl(
	context: RequestDbContext,
	input: { imageUrl?: unknown; isCommonUse?: boolean; sha256?: unknown },
	deps: Deps = defaults(),
) {
	requireUser(context);
	if (input.isCommonUse === true) {
		throw createError({ statusCode: 403, message: "Shared uploads are disabled" });
	}
	const source = await readSource(context, input.imageUrl, deps);
	const type = await detectImageType(source.buffer);
	const sourceSha256 = sha256(source.buffer);
	if (input.sha256 !== undefined && String(input.sha256).toLowerCase() !== sourceSha256) {
		throw createError({ statusCode: 400, message: "Uploaded image does not match its SHA-256 hash" });
	}
	const key = deps.storage.contentKey(sourceSha256);
	try {
		const existing = await findOwnImageByContent(context, key, deps);
		if (existing) {
			return { imageId: existing.id, imageUrl: existing.url, now: Date.now(), reused: true,
				created: false };
		}
		const sanitized = await sanitize(source.buffer, type);
		await deps.storage.putContent(key, sanitized.bytes, sanitized.type);
		const insert = deps.insertImage ?? insertImageForContext;
		const image = await insert(context, uuidv4(), key, false);
		return { imageId: image.id, imageUrl: image.url, now: Date.now(), reused: false,
			created: true };
	} finally {
		if (source.uploadKey) await deps.storage.remove(source.uploadKey);
	}
}

// Model steps receive bytes, never a URL. Images outside local storage (for example course
// CDN images in the restored database) are refused rather than fetched from hosted services.
export async function localModelImage(imageUrl: string, storage = localImageStorage()) {
	const key = storage.keyFromReference(imageUrl);
	if (!key) {
		throw Object.assign(new Error("Local mode only captions images stored in local storage"), {
			statusCode: 400,
		});
	}
	const { buffer, contentType } = await storage.download(key);
	return { image: new Uint8Array(buffer), mimeType: contentType || "image/jpeg" };
}
