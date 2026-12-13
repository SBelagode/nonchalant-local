import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";

type ImageUrlRow = {
	id: string;
	url: string | null;
};

type UrlCheckResult = {
	id: string;
	url: string;
	status: number;
};

type UrlCheckError = {
	id: string;
	url: string;
	error: unknown;
};

type UrlDeleteError = {
	id: string;
	url: string;
	error: unknown;
};

type CheckImageUrlOptions = {
	batchSize?: number;
	concurrency?: number;
	deleteBadRows?: boolean;
};

const DEFAULT_BATCH_SIZE = 200;
const DEFAULT_CONCURRENCY = 10;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_BAD_STATUSES = [400, 401, 403, 404];

function resolvePositiveInt(value: string | undefined, fallback: number) {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveBatchSize(batchSize: number) {
	return resolvePositiveInt(process.env.IMAGE_URL_CHECK_BATCH_SIZE, batchSize);
}

function resolveConcurrency(concurrency: number) {
	return resolvePositiveInt(process.env.IMAGE_URL_CHECK_CONCURRENCY, concurrency);
}

function resolveTimeoutMs() {
	return resolvePositiveInt(process.env.IMAGE_URL_CHECK_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
}

function resolveMaxRows() {
	const parsed = Number.parseInt(process.env.IMAGE_URL_CHECK_MAX_ROWS ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function resolveBadStatuses() {
	const raw = process.env.IMAGE_URL_CHECK_BAD_STATUSES?.trim();
	if (!raw) {
		return new Set(DEFAULT_BAD_STATUSES);
	}

	const parsed = raw
		.split(",")
		.map((value) => Number.parseInt(value.trim(), 10))
		.filter((value) => Number.isFinite(value) && value > 0);

	if (parsed.length === 0) {
		return new Set(DEFAULT_BAD_STATUSES);
	}

	return new Set(parsed);
}

function formatStatusList(statuses: Set<number>) {
	return Array.from(statuses)
		.sort((a, b) => a - b)
		.join("/");
}

async function deleteImageRow(supabase: SupabaseClient, imageId: string) {
	const { error } = await supabase.from("images").delete().eq("id", imageId);

	if (error) {
		throw error;
	}
}

async function fetchStatus(url: string, timeoutMs: number) {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), timeoutMs);

	try {
		const response = await fetch(url, {
			method: "GET",
			redirect: "follow",
			signal: controller.signal,
			headers: {
				"user-agent": "nonchalant-url-check/1.0",
			},
		});

		response.body?.cancel();
		return response.status;
	} finally {
		clearTimeout(timeout);
	}
}

async function processWithConcurrency<T>(
	items: T[],
	concurrency: number,
	handler: (item: T) => Promise<void>,
) {
	const resolvedConcurrency = Math.max(1, Math.min(concurrency, items.length || 1));
	let index = 0;

	const workers = Array.from({ length: resolvedConcurrency }, async () => {
		while (index < items.length) {
			const currentIndex = index;
			index += 1;
			await handler(items[currentIndex]);
		}
	});

	await Promise.all(workers);
}

export async function checkImageUrlErrors(options: CheckImageUrlOptions = {}) {
	if (!process.env.SUPABASE_URL) {
		throw new Error("Missing SUPABASE_URL for image url checks");
	}

	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for image url checks");
	}

	const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
	const batchSizeToUse = resolveBatchSize(options.batchSize ?? DEFAULT_BATCH_SIZE);
	const concurrencyToUse = resolveConcurrency(options.concurrency ?? DEFAULT_CONCURRENCY);
	const timeoutMs = resolveTimeoutMs();
	const maxRows = resolveMaxRows();
	const badStatuses = resolveBadStatuses();
	const badStatusLabel = formatStatusList(badStatuses);
	const deleteBadRows = options.deleteBadRows ?? false;

	let checkedCount = 0;
	let deletedCount = 0;
	let lastId: string | null = null;
	const badResults: UrlCheckResult[] = [];
	const erroredResults: UrlCheckError[] = [];
	const deleteErrors: UrlDeleteError[] = [];

	while (true) {
		const remaining = maxRows > 0 ? Math.max(maxRows - checkedCount, 0) : null;
		if (remaining !== null && remaining <= 0) {
			break;
		}

		const limit = remaining !== null ? Math.min(batchSizeToUse, remaining) : batchSizeToUse;
		let query = supabase
			.from("images")
			.select("id, url")
			.not("url", "is", null)
			.order("id", { ascending: true })
			.limit(limit);

		if (lastId) {
			query = query.gt("id", lastId);
		}

		const { data, error } = await query;

		if (error) {
			throw error;
		}

		const images = (data ?? []) as ImageUrlRow[];

		if (images.length === 0) {
			break;
		}

		await processWithConcurrency(images, concurrencyToUse, async (image) => {
			if (!image.url) {
				return;
			}

			try {
				const status = await fetchStatus(image.url, timeoutMs);
				if (badStatuses.has(status)) {
					badResults.push({
						id: image.id,
						url: image.url,
						status,
					});
					console.log(`[${status}] images.id=${image.id} ${image.url}`);

					if (deleteBadRows) {
						try {
							await deleteImageRow(supabase, image.id);
							deletedCount += 1;
							console.log(`Deleted images.id=${image.id}`);
						} catch (err) {
							deleteErrors.push({
								id: image.id,
								url: image.url,
								error: err,
							});
							console.error(`Failed to delete images.id=${image.id}:`, err);
						}
					}
				}
			} catch (err) {
				erroredResults.push({
					id: image.id,
					url: image.url,
					error: err,
				});
				console.error(`Failed to check images.id=${image.id}:`, err);
			}
		});

		checkedCount += images.length;
		lastId = images[images.length - 1]?.id ?? lastId;
	}

	console.log(`Checked ${checkedCount} image urls.`);

	if (badResults.length === 0) {
		console.log(`No ${badStatusLabel} responses found.`);
	} else {
		console.log(`Found ${badResults.length} urls returning ${badStatusLabel}.`);
	}

	if (deleteBadRows) {
		console.log(`Deleted ${deletedCount} image rows with bad statuses.`);
	}

	if (erroredResults.length > 0) {
		console.log(`Encountered ${erroredResults.length} request errors.`);
	}

	if (deleteErrors.length > 0) {
		console.log(`Encountered ${deleteErrors.length} delete errors.`);
	}

	return {
		checkedCount,
		deletedCount,
		badResults,
		erroredResults,
		deleteErrors,
	};
}
