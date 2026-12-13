import { createOpenAI } from "@ai-sdk/openai";
import { generateObject } from "ai";
import { createError } from "h3";
import { z } from "zod";
import type {
	DedupeBucket,
	DedupeBucketNameInput,
	DedupeCaptionEntry,
	DedupeCaptionInput,
	DedupeCaptionsResponse,
	DedupeMethodResult,
	NameDedupeBucketsResponse,
} from "~/types/dedupe";
import { type AuthPrincipal, requireScope } from "~/utils/authenticate-request";
import type { RequestDbContext } from "~/utils/request-db-context";

export const DEDUPE_EMBEDDING_MODEL = "text-embedding-3-large";
export const COSINE_GROUPING_THRESHOLD = 0.4;
export const MIN_DEDUPE_GROUP_SIZE = 2;
export const HDBSCAN_MIN_CLUSTER_SIZE = 2;
export const HDBSCAN_MIN_SAMPLES = 1;
export const MAX_DEDUPE_CAPTIONS = 500;
export const EMBEDDING_BATCH_SIZE = 128;
export const MAX_DEDUPE_BUCKET_NAME_BUCKETS = 100;
export const MAX_DEDUPE_BUCKET_NAME_CAPTIONS_PER_BUCKET = 50;
export const DEFAULT_DEDUPE_BUCKET_NAME = "Similar Captions";
export const DEFAULT_DEDUPE_BUCKET_NAME_MODEL = "gpt-5.4-2026-03-05";

const OPENAI_EMBEDDINGS_URL = "https://api.openai.com/v1/embeddings";

const dedupeBucketNameSchema = z.object({
	names: z.array(
		z.object({
			id: z.string().min(1),
			name: z.string().min(1),
		}),
	),
});

type EmbeddedCaption = DedupeCaptionInput & {
	embedding: number[];
	magnitude: number;
	normalized: number[];
};

type Edge = {
	left: number;
	right: number;
	weight: number;
};

type DisjointSet = {
	find(index: number): number;
	union(left: number, right: number): boolean;
};

type OpenAIEmbeddingResponse = {
	data?: Array<{ index: number; embedding: number[] }>;
	error?: { message?: string };
};

type CaptionMappingRow = {
	id: number;
	caption_id: string;
	captions:
		| {
				id: string;
				content: string | null;
				image_id: string | null;
				like_count: number | null;
				images: { url: string | null } | null;
		  }
		| Array<{
				id: string;
				content: string | null;
				image_id: string | null;
				like_count: number | null;
				images: { url: string | null } | null;
		  }>
		| null;
};

export function normalizeDedupeStudyId(value: unknown) {
	const studyId = Number(value);

	if (!Number.isInteger(studyId) || studyId <= 0) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "studyId is required",
		});
	}

	return studyId;
}

export function normalizeDedupeBody(body: unknown) {
	if (body == null || typeof body !== "object" || Array.isArray(body)) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "Request body must be an object",
		});
	}

	return {
		studyId: normalizeDedupeStudyId((body as Partial<{ studyId: unknown }>).studyId),
	};
}

export function normalizeNameDedupeBucketsBody(body: unknown): DedupeBucketNameInput[] {
	if (body == null || typeof body !== "object" || Array.isArray(body)) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "Request body must be an object",
		});
	}

	const buckets = (body as Partial<{ buckets: unknown }>).buckets;
	if (!Array.isArray(buckets) || buckets.length === 0) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "At least one bucket is required",
		});
	}

	if (buckets.length > MAX_DEDUPE_BUCKET_NAME_BUCKETS) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `Bucket naming supports up to ${MAX_DEDUPE_BUCKET_NAME_BUCKETS} buckets at a time`,
		});
	}

	return buckets.map((bucket, index) => normalizeNameDedupeBucket(bucket, index));
}

export async function requireCaptionDedupeAccess(
	principal: AuthPrincipal,
	context: RequestDbContext,
) {
	if (principal.type === "machine") {
		requireScope(principal, "captions:write");
		return;
	}

	const { data, error } = await context.supabase
		.from("profiles")
		.select("is_superadmin")
		.eq("id", principal.userId)
		.single();

	if (error) {
		throw createError({
			statusCode: 500,
			statusMessage: "Server Error",
			message: "Failed to verify permissions",
			data: error,
		});
	}

	if (!data?.is_superadmin) {
		throw createError({
			statusCode: 403,
			statusMessage: "Forbidden",
			message: "Forbidden",
		});
	}
}

export async function dedupeCaptionsForStudy(context: RequestDbContext, studyId: number) {
	const captions = await getDedupeCaptionsForStudy(context, studyId);
	const embeddings = await createCaptionEmbeddings(captions);

	return buildDedupeResponse({
		studyId,
		captions,
		embeddings,
		embeddingModel: DEDUPE_EMBEDDING_MODEL,
	});
}

export async function nameDedupeBuckets(
	buckets: DedupeBucketNameInput[],
): Promise<NameDedupeBucketsResponse> {
	const apiKey = process.env.OPENAI_API_KEY;
	if (!apiKey) {
		throw createError({
			statusCode: 500,
			statusMessage: "Server Error",
			message: "Missing OPENAI_API_KEY",
		});
	}

	const openAi = createOpenAI({ apiKey });
	const modelId = process.env.DEDUPE_BUCKET_NAME_MODEL?.trim() || DEFAULT_DEDUPE_BUCKET_NAME_MODEL;
	const { object } = await generateObject({
		model: openAi.responses(modelId),
		temperature: 0.2,
		schema: dedupeBucketNameSchema,
		system:
			"You name groups of related meme captions. Return short, specific names only. Each name must be 2 to 4 words.",
		prompt: [
			"Create one concise name for each caption bucket.",
			"Names should describe the shared joke, situation, tone, or action.",
			"Return each input id exactly once.",
			"",
			JSON.stringify({ buckets }, null, 2),
		].join("\n"),
	});

	const namesById = new Map(object.names.map((name) => [name.id, name.name]));

	return {
		names: buckets.map((bucket) => ({
			id: bucket.id,
			name: sanitizeBucketName(namesById.get(bucket.id)),
		})),
	};
}

export async function getDedupeCaptionsForStudy(
	context: RequestDbContext,
	studyId: number,
): Promise<DedupeCaptionInput[]> {
	const { data, error } = await context.supabase
		.from("study_caption_mappings")
		.select(
			`
			id,
			caption_id,
			captions (
				id,
				content,
				image_id,
				like_count,
				images ( url )
			)
		`,
		)
		.eq("study_id", studyId)
		.order("created_datetime_utc", { ascending: false })
		.range(0, MAX_DEDUPE_CAPTIONS);

	if (error) {
		throw createError({
			statusCode: 500,
			statusMessage: "Server Error",
			message: "Failed to fetch study captions",
			data: error,
		});
	}

	const rows = (data ?? []) as unknown as CaptionMappingRow[];

	if (rows.length === 0) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: "At least one caption is required",
		});
	}

	if (rows.length > MAX_DEDUPE_CAPTIONS) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `Dedupe supports up to ${MAX_DEDUPE_CAPTIONS} captions at a time`,
		});
	}

	return rows.map(mappingRowToDedupeCaption);
}

export async function createCaptionEmbeddings(captions: DedupeCaptionInput[]) {
	const embeddableCaptions = captions.filter((caption) => caption.caption.trim().length > 0);
	const embeddings = await createEmbeddings(embeddableCaptions.map((caption) => caption.caption));
	const embeddingsByMappingId = new Map<number, number[]>();

	embeddableCaptions.forEach((caption, index) => {
		embeddingsByMappingId.set(caption.mappingId, embeddings[index] ?? []);
	});

	return captions.map((caption) => embeddingsByMappingId.get(caption.mappingId) ?? []);
}

export async function createEmbeddings(input: string[]) {
	if (input.length === 0) {
		return [];
	}

	const apiKey = process.env.OPENAI_API_KEY;
	if (!apiKey) {
		throw createError({
			statusCode: 500,
			statusMessage: "Server Error",
			message: "Missing OPENAI_API_KEY",
		});
	}

	const embeddings: number[][] = [];

	for (let start = 0; start < input.length; start += EMBEDDING_BATCH_SIZE) {
		const batch = input.slice(start, start + EMBEDDING_BATCH_SIZE);
		const response = await fetch(OPENAI_EMBEDDINGS_URL, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${apiKey}`,
			},
			body: JSON.stringify({
				input: batch,
				model: DEDUPE_EMBEDDING_MODEL,
				encoding_format: "float",
			}),
		});

		const body = (await response.json().catch(() => ({}))) as OpenAIEmbeddingResponse;
		if (!response.ok) {
			throw createError({
				statusCode: 502,
				statusMessage: "Bad Gateway",
				message: body.error?.message || `OpenAI embeddings failed with ${response.status}`,
			});
		}

		const batchEmbeddings = [...(body.data ?? [])]
			.sort((left, right) => left.index - right.index)
			.map((item) => item.embedding);

		if (batchEmbeddings.length !== batch.length) {
			throw createError({
				statusCode: 502,
				statusMessage: "Bad Gateway",
				message: `Embedding count mismatch. Expected ${batch.length}, received ${batchEmbeddings.length}.`,
			});
		}

		embeddings.push(...batchEmbeddings);
	}

	return embeddings;
}

export function buildDedupeResponse(params: {
	studyId: number;
	captions: DedupeCaptionInput[];
	embeddings: number[][];
	embeddingModel: string;
}): DedupeCaptionsResponse {
	return {
		studyId: params.studyId,
		...buildDedupeResults(params),
	};
}

export function buildDedupeResults(params: {
	captions: DedupeCaptionInput[];
	embeddings: number[][];
	embeddingModel: string;
}): Omit<DedupeCaptionsResponse, "studyId"> {
	const embedded = params.captions.map((caption, index) => {
		const embedding = params.embeddings[index] ?? [];
		const magnitude = vectorMagnitude(embedding);
		return {
			...caption,
			embedding,
			magnitude,
			normalized: normalizeVector(embedding, magnitude),
		};
	});
	const embeddingDimensions =
		embedded.find((caption) => caption.embedding.length > 0)?.embedding.length ?? 0;

	return {
		embeddingModel: params.embeddingModel,
		embeddingDimensions,
		generatedAt: new Date().toISOString(),
		cosine: buildCosineResult(embedded),
		hdbscan: buildHdbscanResult(embedded),
	};
}

function mappingRowToDedupeCaption(row: CaptionMappingRow): DedupeCaptionInput {
	const caption = Array.isArray(row.captions) ? row.captions[0] : row.captions;

	return {
		mappingId: row.id,
		captionId: row.caption_id,
		caption: caption?.content?.trim() ?? "",
		imageId: caption?.image_id ?? null,
		imageUrl: caption?.images?.url ?? null,
		likeCount: caption?.like_count ?? null,
	};
}

function buildCosineResult(captions: EmbeddedCaption[]): DedupeMethodResult {
	const similarities = buildCosineSimilarityMatrix(captions);
	let comparedPairCount = 0;
	let matchedPairCount = 0;

	for (let left = 0; left < captions.length; left += 1) {
		for (let right = left + 1; right < captions.length; right += 1) {
			comparedPairCount += 1;
			const similarity = similarities[left]?.[right] ?? 0;

			if (similarity >= COSINE_GROUPING_THRESHOLD) {
				matchedPairCount += 1;
			}
		}
	}

	const groupedIndexes = buildPairwiseCompleteGroups(captions, similarities);
	const bucketed = new Set(groupedIndexes.flat());
	const buckets = groupedIndexes.map((indexes, index) =>
		createBucket(`cosine-${index + 1}`, `Cosine Group ${index + 1}`, indexes, captions),
	);
	const other = captions
		.map((caption, index) => ({ caption, index }))
		.filter(({ index }) => !bucketed.has(index))
		.map(({ caption }) => toEntry(caption));

	return {
		method: "cosine",
		buckets,
		other,
		metadata: {
			threshold: COSINE_GROUPING_THRESHOLD,
			minGroupSize: MIN_DEDUPE_GROUP_SIZE,
			comparedPairCount,
			matchedPairCount,
		},
	};
}

function buildHdbscanResult(captions: EmbeddedCaption[]): DedupeMethodResult {
	const count = captions.length;
	if (count < HDBSCAN_MIN_CLUSTER_SIZE) {
		return {
			method: "hdbscan",
			buckets: [],
			other: captions.map((caption) => toEntry(caption)),
			metadata: hdbscanMetadata(0),
		};
	}

	const distances = buildCosineDistanceMatrix(captions);
	const coreDistances = distances.map((row, index) =>
		kthNearestDistance(
			row.filter((_, candidateIndex) => candidateIndex !== index),
			HDBSCAN_MIN_SAMPLES,
		),
	);
	const mutualReachabilityEdges = buildMutualReachabilityEdges(distances, coreDistances);
	const mst = buildMinimumSpanningTree(count, mutualReachabilityEdges);
	const cutWeight = selectHdbscanCutWeight(mst);
	const adjacency = new Map<number, Set<number>>();

	for (const edge of mst) {
		if (edge.weight <= cutWeight) {
			addUndirectedEdge(adjacency, edge.left, edge.right);
		}
	}

	const similarityMatrix = distances.map((row) => row.map((distance) => 1 - distance));
	const components = connectedComponents(adjacency)
		.filter((component) => component.length >= HDBSCAN_MIN_CLUSTER_SIZE)
		.flatMap((component) => buildPairwiseCompleteGroups(captions, similarityMatrix, component))
		.sort((left, right) => left[0] - right[0]);
	const clustered = new Set(components.flat());
	const outlierScores = computeOutlierScores(distances);

	const buckets = components.map((indexes, index) =>
		createBucket(`hdbscan-${index + 1}`, `HDBSCAN Group ${index + 1}`, indexes, captions, {
			membershipProbability: 1,
			outlierScores,
		}),
	);
	const other = captions
		.map((caption, index) => ({ caption, index }))
		.filter(({ index }) => !clustered.has(index))
		.map(({ caption, index }) =>
			toEntry(caption, {
				membershipProbability: null,
				outlierScore: outlierScores[index],
			}),
		);

	return {
		method: "hdbscan",
		buckets,
		other,
		metadata: hdbscanMetadata(cutWeight),
	};
}

function hdbscanMetadata(cutWeight: number): Record<string, number | string | null> {
	return {
		minClusterSize: HDBSCAN_MIN_CLUSTER_SIZE,
		minSamples: HDBSCAN_MIN_SAMPLES,
		metric: "precomputed-cosine-distance",
		clusterSelectionMethod: "eom",
		cutWeight,
	};
}

function createBucket(
	id: string,
	label: string,
	indexes: number[],
	captions: EmbeddedCaption[],
	hdbscan?: { membershipProbability: number; outlierScores: number[] },
): DedupeBucket {
	const sortedIndexes = [...indexes].sort((left, right) => {
		const leftMappingId = captions[left]?.mappingId ?? 0;
		const rightMappingId = captions[right]?.mappingId ?? 0;
		return leftMappingId - rightMappingId;
	});

	return {
		id,
		label,
		mappingIds: sortedIndexes.map((index) => captions[index].mappingId),
		captions: sortedIndexes.map((index) =>
			toEntry(captions[index], {
				membershipProbability: hdbscan?.membershipProbability,
				outlierScore: hdbscan?.outlierScores[index],
			}),
		),
	};
}

function toEntry(
	caption: EmbeddedCaption,
	extras?: { membershipProbability?: number | null; outlierScore?: number | null },
): DedupeCaptionEntry {
	return {
		mappingId: caption.mappingId,
		captionId: caption.captionId,
		caption: caption.caption,
		imageId: caption.imageId,
		imageUrl: caption.imageUrl,
		likeCount: caption.likeCount,
		membershipProbability: extras?.membershipProbability,
		outlierScore: extras?.outlierScore,
	};
}

function normalizeNameDedupeBucket(bucket: unknown, index: number): DedupeBucketNameInput {
	if (bucket == null || typeof bucket !== "object" || Array.isArray(bucket)) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `Bucket at index ${index} must be an object`,
		});
	}

	const bucketBody = bucket as Partial<{ id: unknown; captions: unknown }>;
	const id = typeof bucketBody.id === "string" ? bucketBody.id.trim() : "";
	if (!id) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `Bucket at index ${index} requires an id`,
		});
	}

	if (!Array.isArray(bucketBody.captions) || bucketBody.captions.length === 0) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `Bucket ${id} requires at least one caption`,
		});
	}

	if (bucketBody.captions.length > MAX_DEDUPE_BUCKET_NAME_CAPTIONS_PER_BUCKET) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `Bucket ${id} supports up to ${MAX_DEDUPE_BUCKET_NAME_CAPTIONS_PER_BUCKET} captions`,
		});
	}

	const captions = bucketBody.captions
		.map((caption) => {
			if (typeof caption === "string") {
				return { caption: caption.trim() };
			}

			if (caption == null || typeof caption !== "object" || Array.isArray(caption)) {
				return { caption: "" };
			}

			const text = (caption as Partial<{ caption: unknown }>).caption;
			return { caption: typeof text === "string" ? text.trim() : "" };
		})
		.filter((caption) => caption.caption.length > 0);

	if (captions.length === 0) {
		throw createError({
			statusCode: 400,
			statusMessage: "Bad Request",
			message: `Bucket ${id} requires at least one non-empty caption`,
		});
	}

	return { id, captions };
}

function sanitizeBucketName(value: string | undefined) {
	const cleaned = (value ?? "")
		.trim()
		.replace(/^["'`([{]+|["'`\])}.!?:;,]+$/g, "")
		.replace(/\s+/g, " ")
		.trim();
	const words = cleaned.split(/\s+/).filter(Boolean);

	if (words.length < 2 || words.length > 4) {
		return DEFAULT_DEDUPE_BUCKET_NAME;
	}

	const normalizedWords = words
		.map((word) => word.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ""))
		.filter(Boolean);

	if (normalizedWords.length < 2 || normalizedWords.length > 4) {
		return DEFAULT_DEDUPE_BUCKET_NAME;
	}

	return normalizedWords.join(" ");
}

function buildCosineSimilarityMatrix(captions: EmbeddedCaption[]) {
	const matrix = Array.from({ length: captions.length }, () =>
		Array.from({ length: captions.length }, () => 0),
	);

	for (let left = 0; left < captions.length; left += 1) {
		matrix[left][left] = 1;
		for (let right = left + 1; right < captions.length; right += 1) {
			const similarity = cosineSimilarity(
				captions[left].embedding,
				captions[left].magnitude,
				captions[right].embedding,
				captions[right].magnitude,
			);
			matrix[left][right] = similarity;
			matrix[right][left] = similarity;
		}
	}

	return matrix;
}

function buildPairwiseCompleteGroups(
	captions: EmbeddedCaption[],
	similarities: number[][],
	candidateIndexes = captions.map((_, index) => index),
) {
	const candidateSet = new Set(candidateIndexes);
	const assigned = new Set<number>();
	const groups: number[][] = [];
	const edges: Array<{ left: number; right: number; similarity: number }> = [];

	for (let leftPosition = 0; leftPosition < candidateIndexes.length; leftPosition += 1) {
		const left = candidateIndexes[leftPosition];
		for (
			let rightPosition = leftPosition + 1;
			rightPosition < candidateIndexes.length;
			rightPosition += 1
		) {
			const right = candidateIndexes[rightPosition];
			const similarity = similarities[left]?.[right] ?? 0;
			if (similarity >= COSINE_GROUPING_THRESHOLD) {
				edges.push({ left, right, similarity });
			}
		}
	}

	edges.sort((left, right) => {
		if (right.similarity !== left.similarity) return right.similarity - left.similarity;
		if (left.left !== right.left) return left.left - right.left;
		return left.right - right.right;
	});

	for (const edge of edges) {
		if (!candidateSet.has(edge.left) || !candidateSet.has(edge.right)) continue;
		const leftGroup = groups.find((group) => group.includes(edge.left));
		const rightGroup = groups.find((group) => group.includes(edge.right));

		if (!leftGroup && !rightGroup) {
			groups.push([edge.left, edge.right]);
			assigned.add(edge.left);
			assigned.add(edge.right);
			continue;
		}

		if (leftGroup && !rightGroup && !assigned.has(edge.right)) {
			addToGroupIfPairwiseComplete(leftGroup, edge.right, similarities, assigned);
			continue;
		}

		if (!leftGroup && rightGroup && !assigned.has(edge.left)) {
			addToGroupIfPairwiseComplete(rightGroup, edge.left, similarities, assigned);
			continue;
		}

		if (
			leftGroup &&
			rightGroup &&
			leftGroup !== rightGroup &&
			groupsCanMerge(leftGroup, rightGroup, similarities)
		) {
			leftGroup.push(...rightGroup);
			groups.splice(groups.indexOf(rightGroup), 1);
		}
	}

	return groups
		.map((group) => group.sort((left, right) => left - right))
		.filter((group) => group.length >= MIN_DEDUPE_GROUP_SIZE)
		.sort((left, right) => {
			const leftMappingId = Math.min(...left.map((index) => captions[index]?.mappingId ?? 0));
			const rightMappingId = Math.min(...right.map((index) => captions[index]?.mappingId ?? 0));
			return leftMappingId - rightMappingId;
		});
}

function addToGroupIfPairwiseComplete(
	group: number[],
	candidate: number,
	similarities: number[][],
	assigned: Set<number>,
) {
	if (
		group.every((member) => (similarities[member]?.[candidate] ?? 0) >= COSINE_GROUPING_THRESHOLD)
	) {
		group.push(candidate);
		assigned.add(candidate);
	}
}

function groupsCanMerge(left: number[], right: number[], similarities: number[][]) {
	return left.every((leftIndex) =>
		right.every(
			(rightIndex) => (similarities[leftIndex]?.[rightIndex] ?? 0) >= COSINE_GROUPING_THRESHOLD,
		),
	);
}

function vectorMagnitude(vector: number[]) {
	let sum = 0;
	for (const value of vector) {
		sum += value * value;
	}
	return Math.sqrt(sum);
}

function normalizeVector(vector: number[], magnitude: number) {
	if (magnitude === 0) return vector.map(() => 0);
	return vector.map((value) => value / magnitude);
}

function cosineSimilarity(a: number[], magnitudeA: number, b: number[], magnitudeB: number) {
	if (a.length !== b.length || magnitudeA === 0 || magnitudeB === 0) return 0;

	let dotProduct = 0;
	for (let index = 0; index < a.length; index += 1) {
		dotProduct += a[index] * b[index];
	}

	return dotProduct / (magnitudeA * magnitudeB);
}

function buildCosineDistanceMatrix(captions: EmbeddedCaption[]) {
	const matrix = Array.from({ length: captions.length }, () =>
		Array.from({ length: captions.length }, () => 0),
	);

	for (let left = 0; left < captions.length; left += 1) {
		for (let right = left + 1; right < captions.length; right += 1) {
			const distance = cosineDistance(captions[left].normalized, captions[right].normalized);
			matrix[left][right] = distance;
			matrix[right][left] = distance;
		}
	}

	return matrix;
}

function cosineDistance(leftVector: number[], rightVector: number[]) {
	if (leftVector.length === 0 || leftVector.length !== rightVector.length) {
		return 2;
	}

	let similarity = 0;
	for (let index = 0; index < leftVector.length; index += 1) {
		const leftValue = leftVector[index];
		const rightValue = rightVector[index];
		if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue)) {
			return 2;
		}
		similarity += leftValue * rightValue;
	}

	return Math.max(0, Math.min(2, 1 - similarity));
}

function kthNearestDistance(distances: number[], k: number) {
	const sorted = [...distances].sort((left, right) => left - right);
	return sorted[Math.min(Math.max(k - 1, 0), sorted.length - 1)] ?? 0;
}

function buildMutualReachabilityEdges(distances: number[][], coreDistances: number[]) {
	const edges: Edge[] = [];

	for (let left = 0; left < distances.length; left += 1) {
		for (let right = left + 1; right < distances.length; right += 1) {
			edges.push({
				left,
				right,
				weight: Math.max(coreDistances[left], coreDistances[right], distances[left][right]),
			});
		}
	}

	return edges;
}

function buildMinimumSpanningTree(count: number, edges: Edge[]) {
	const disjointSet = createDisjointSet(count);
	const mst: Edge[] = [];

	for (const edge of [...edges].sort((left, right) => left.weight - right.weight)) {
		if (disjointSet.union(edge.left, edge.right)) {
			mst.push(edge);
			if (mst.length === count - 1) break;
		}
	}

	return mst;
}

function selectHdbscanCutWeight(mst: Edge[]) {
	if (mst.length === 0) return 0;
	const weights = mst.map((edge) => edge.weight).sort((left, right) => left - right);
	const median = weights[Math.floor(weights.length / 2)] ?? weights[weights.length - 1];
	const percentile = weights[Math.floor(weights.length * 0.35)] ?? median;
	return Math.min(median, percentile, 1 - COSINE_GROUPING_THRESHOLD);
}

function computeOutlierScores(distances: number[][]) {
	return distances.map((row, index) => {
		const nearest = row
			.filter((_, candidateIndex) => candidateIndex !== index)
			.sort((left, right) => left - right)[0];
		return Number((nearest ?? 0).toFixed(6));
	});
}

function addUndirectedEdge(adjacency: Map<number, Set<number>>, left: number, right: number) {
	if (!adjacency.has(left)) adjacency.set(left, new Set());
	if (!adjacency.has(right)) adjacency.set(right, new Set());
	adjacency.get(left)?.add(right);
	adjacency.get(right)?.add(left);
}

function connectedComponents(adjacency: Map<number, Set<number>>) {
	const visited = new Set<number>();
	const components: number[][] = [];

	for (const node of [...adjacency.keys()].sort((left, right) => left - right)) {
		if (visited.has(node)) continue;

		const component: number[] = [];
		const stack = [node];
		visited.add(node);

		while (stack.length > 0) {
			const current = stack.pop();
			if (current == null) continue;
			component.push(current);

			for (const neighbor of [...(adjacency.get(current) ?? [])].sort(
				(left, right) => left - right,
			)) {
				if (visited.has(neighbor)) continue;
				visited.add(neighbor);
				stack.push(neighbor);
			}
		}

		components.push(component.sort((left, right) => left - right));
	}

	return components.sort((left, right) => left[0] - right[0]);
}

function createDisjointSet(count: number): DisjointSet {
	const parent = Array.from({ length: count }, (_, index) => index);
	const rank = Array.from({ length: count }, () => 0);

	const find = (index: number): number => {
		if (parent[index] !== index) {
			parent[index] = find(parent[index]);
		}
		return parent[index];
	};

	return {
		find,
		union(left: number, right: number) {
			const leftRoot = find(left);
			const rightRoot = find(right);
			if (leftRoot === rightRoot) return false;

			if (rank[leftRoot] < rank[rightRoot]) {
				parent[leftRoot] = rightRoot;
			} else if (rank[leftRoot] > rank[rightRoot]) {
				parent[rightRoot] = leftRoot;
			} else {
				parent[rightRoot] = leftRoot;
				rank[leftRoot] += 1;
			}
			return true;
		},
	};
}
