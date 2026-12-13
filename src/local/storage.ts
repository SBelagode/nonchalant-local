// LOCAL DEVELOPMENT ONLY. Supabase Storage in place of the course's S3 buckets and CDN.
//
// Objects live in a PRIVATE bucket. The database never stores a signed URL: images.url holds a
// stable reference to this local API (http://127.0.0.1:<port>/local-images/<key>), and each
// request for it is redirected to a short-lived signed URL. Expired signatures therefore never
// break a saved image. Model steps download the bytes with the service role instead, so no URL
// is shared with an AI provider.
//
// Keys:
//   uploads/<userId>/<uuid>   one-time browser upload target, deleted after ingestion
//   content/<sha256>          the stored, metadata-stripped image, shared by identical uploads
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createError } from "h3";
import { localConfig, type LocalConfig } from "./config";

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const uploadKey = new RegExp(`^uploads/(${uuid})/${uuid}$`);
const contentKey = /^content\/[0-9a-f]{64}$/;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export const REFERENCE_PATH = "/local-images/";

type StorageBucketApi = {
	createSignedUploadUrl(path: string): Promise<{
		data: { signedUrl: string; path: string; token: string } | null;
		error: { message: string } | null;
	}>;
	createSignedUrl(
		path: string,
		expiresIn: number,
	): Promise<{ data: { signedUrl: string } | null; error: { message: string } | null }>;
	download(path: string): Promise<{ data: Blob | null; error: { message: string } | null }>;
	upload(
		path: string,
		body: Buffer,
		options: { contentType: string; upsert: boolean; cacheControl?: string },
	): Promise<{ error: { message: string; statusCode?: string } | null }>;
	remove(paths: string[]): Promise<{ error: { message: string } | null }>;
};

export type LocalImageStorage = ReturnType<typeof createLocalImageStorage>;

export function isValidKey(key: string) {
	return uploadKey.test(key) || contentKey.test(key);
}

export function createLocalImageStorage(
	config: Pick<LocalConfig, "publicApiUrl" | "bucket" | "signedUrlTtlSeconds">,
	bucketApi: StorageBucketApi,
) {
	const referenceUrl = (key: string) => {
		if (!isValidKey(key)) throw new Error("Invalid storage key");
		return new URL(`${REFERENCE_PATH}${key}`, config.publicApiUrl).toString();
	};

	// Accepts only exact references to this API. Anything else is not local storage.
	const keyFromReference = (value: string): string | null => {
		if (typeof value !== "string" || !URL.canParse(value)) return null;
		const url = new URL(value);
		if (url.origin !== config.publicApiUrl.origin || url.search || url.hash) return null;
		if (!url.pathname.startsWith(REFERENCE_PATH)) return null;
		const key = url.pathname.slice(REFERENCE_PATH.length);
		return isValidKey(key) && referenceUrl(key) === value ? key : null;
	};

	return {
		referenceUrl,
		keyFromReference,
		contentKey: (sha256: string) => {
			if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid content hash");
			return `content/${sha256}`;
		},
		uploadOwner: (key: string) => key.match(uploadKey)?.[1] ?? null,

		async createUploadTarget(userId: string) {
			if (!new RegExp(`^${uuid}$`).test(userId)) throw new Error("Invalid user ID");
			const key = `uploads/${userId}/${randomUUID()}`;
			const { data, error } = await bucketApi.createSignedUploadUrl(key);
			if (error || !data) throw createError({ statusCode: 502, message: "Storage unavailable" });
			return { presignedUrl: data.signedUrl, cdnUrl: referenceUrl(key) };
		},

		async signedReadUrl(key: string) {
			if (!isValidKey(key)) throw createError({ statusCode: 404, message: "Not found" });
			const { data, error } = await bucketApi.createSignedUrl(key, config.signedUrlTtlSeconds);
			if (error || !data) throw createError({ statusCode: 404, message: "Not found" });
			return data.signedUrl;
		},

		async download(key: string) {
			if (!isValidKey(key)) throw createError({ statusCode: 404, message: "Not found" });
			const { data, error } = await bucketApi.download(key);
			if (error || !data) throw createError({ statusCode: 404, message: "Image not found" });
			if (data.size > MAX_IMAGE_BYTES) {
				throw createError({ statusCode: 413, message: "Image is too large" });
			}
			return { buffer: Buffer.from(await data.arrayBuffer()), contentType: data.type };
		},

		// Content keys are named by hash, so an existing object already holds these bytes.
		async putContent(key: string, body: Buffer, contentType: string) {
			if (!contentKey.test(key)) throw new Error("Invalid content key");
			const { error } = await bucketApi.upload(key, body, {
				contentType,
				upsert: false,
				cacheControl: "31536000",
			});
			if (error && !/exists|duplicate/i.test(error.message) && error.statusCode !== "409") {
				throw createError({ statusCode: 502, message: "Storage upload failed" });
			}
		},

		async remove(key: string) {
			if (!uploadKey.test(key)) return;
			await bucketApi.remove([key]).catch(() => undefined);
		},
	};
}

let cached: LocalImageStorage | null = null;
export function localImageStorage() {
	if (cached) return cached;
	const config = localConfig();
	const client = createClient(config.supabaseUrl, process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", {
		auth: { persistSession: false, autoRefreshToken: false },
	});
	cached = createLocalImageStorage(
		config,
		client.storage.from(config.bucket) as unknown as StorageBucketApi,
	);
	return cached;
}
