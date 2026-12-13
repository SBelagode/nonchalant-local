import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireServiceRoleAuditUserId, withUpdateAuditFields } from "./audit-fields.ts";
import { embedText } from "./embeddings.ts";

type ImageEmbeddingRow = {
	id: string;
	image_description: string | null;
	celebrity_recognition: string | null;
};

type BackfillImageEmbeddingsOptions = {
	batchSize?: number;
	concurrency?: number;
};

const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_CONCURRENCY = 5;

function resolvePositiveInt(value: string | undefined, fallback: number) {
	const parsed = Number.parseInt(value ?? "", 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function resolveBatchSize(batchSize: number) {
	return resolvePositiveInt(process.env.IMAGE_EMBEDDING_BACKFILL_BATCH_SIZE, batchSize);
}

function resolveConcurrency(concurrency: number) {
	return resolvePositiveInt(process.env.IMAGE_EMBEDDING_BACKFILL_CONCURRENCY, concurrency);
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
			await handler(items[currentIndex] as T);
		}
	});

	await Promise.all(workers);
}

async function saveImageEmbedding(
	supabase: SupabaseClient,
	imageId: string,
	imageDescription: string | null,
	modifiedByUserId: string,
) {
	if (!imageDescription || imageDescription.trim().length === 0) {
		throw new Error("image_description is empty; cannot generate embedding");
	}

	const embedding = await embedText(imageDescription);

	const { error: updateError } = await supabase
		.from("images")
		.update(
			withUpdateAuditFields(
				{
					embedding,
				},
				modifiedByUserId,
			),
		)
		.eq("id", imageId);

	if (updateError) {
		throw updateError;
	}
}

export async function backfillImageEmbeddings(
	batchSizeOrOptions: number | BackfillImageEmbeddingsOptions = DEFAULT_BATCH_SIZE,
) {
	if (!process.env.SUPABASE_URL) {
		throw new Error("Missing SUPABASE_URL for image embedding backfill");
	}

	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for image embedding backfill");
	}

	const batchSizeInput =
		typeof batchSizeOrOptions === "number"
			? batchSizeOrOptions
			: (batchSizeOrOptions.batchSize ?? DEFAULT_BATCH_SIZE);
	const concurrencyInput =
		typeof batchSizeOrOptions === "number"
			? DEFAULT_CONCURRENCY
			: (batchSizeOrOptions.concurrency ?? DEFAULT_CONCURRENCY);

	const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
	const auditUserId = await requireServiceRoleAuditUserId(supabase);
	const safeBatchSize =
		Number.isInteger(batchSizeInput) && batchSizeInput > 0 ? batchSizeInput : DEFAULT_BATCH_SIZE;
	const safeConcurrency =
		Number.isInteger(concurrencyInput) && concurrencyInput > 0
			? concurrencyInput
			: DEFAULT_CONCURRENCY;
	const batchSizeToUse = resolveBatchSize(safeBatchSize);
	const concurrencyToUse = resolveConcurrency(safeConcurrency);

	let processedCount = 0;
	const failedIds: string[] = [];

	console.log(
		`Starting image embedding backfill with batch size ${batchSizeToUse} and concurrency ${concurrencyToUse}.`,
	);

	while (true) {
		const { data, error } = await supabase
			.from("images")
			.select("id, image_description, celebrity_recognition")
			.is("embedding", null)
			.not("image_description", "is", null)
			.not("celebrity_recognition", "is", null)
			.order("id", { ascending: true })
			.limit(batchSizeToUse);

		if (error) {
			throw error;
		}

		const images = (data ?? []) as ImageEmbeddingRow[];

		if (images.length === 0) {
			break;
		}

		await processWithConcurrency(images, concurrencyToUse, async (image) => {
			try {
				await saveImageEmbedding(supabase, image.id, image.image_description, auditUserId);
				processedCount += 1;
				console.log(`Backfilled images.id=${image.id}`);
			} catch (err) {
				failedIds.push(image.id);
				console.error(`Failed to backfill images.id=${image.id}:`, err);
			}
		});
	}

	console.log(`\n\nBackfill complete. Processed ${processedCount} images.\n`);

	if (failedIds.length > 0) {
		throw new Error(`Failed to backfill embeddings for images rows: ${failedIds.join(", ")}`);
	}
}
