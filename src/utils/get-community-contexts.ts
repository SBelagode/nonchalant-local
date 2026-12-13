import { createClient } from "@supabase/supabase-js";
import type { RequestDbContext } from "./request-db-context";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

function getSupabaseClient(jwt?: string) {
	return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!, {
		global: jwt
			? {
					headers: {
						Authorization: `Bearer ${jwt}`,
					},
				}
			: undefined,
	});
}

function getServiceRoleClient() {
	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		return null;
	}

	return createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY);
}

type CommunityContextRow = {
	content: string;
	embedding?: number[] | null;
	start_datetime_utc: string | null;
	end_datetime_utc: string | null;
	priority: number;
	communities: { name: string } | { name: string }[] | null;
	community_context_tag_mappings:
		| {
				community_context_tags: {
					name: string | null;
				} | null;
		  }[]
		| {
				community_context_tags: {
					name: string | null;
				}[];
		  }[]
		| null;
};

type CommunityContextResponse = {
	content: string;
	start_datetime_utc: string | null;
	end_datetime_utc: string | null;
	priority: number;
	community_name: string | null;
	tags: string[];
	relevance_score: number | null;
};

function mapCommunityContextRow(
	context: CommunityContextRow,
	relevanceScore: number | null = null,
): CommunityContextResponse {
	const community = context.communities;
	const communityName = Array.isArray(community)
		? (community[0]?.name ?? null)
		: (community?.name ?? null);

	const tags: string[] = [];
	const mappings = context.community_context_tag_mappings ?? [];

	if (Array.isArray(mappings)) {
		for (const mapping of mappings) {
			const contextTags = mapping.community_context_tags;

			if (Array.isArray(contextTags)) {
				for (const tag of contextTags) {
					const tagName = tag?.name ?? null;
					if (tagName) {
						tags.push(tagName);
					}
				}
			} else {
				const tagName = contextTags?.name ?? null;
				if (tagName) {
					tags.push(tagName);
				}
			}
		}
	}

	return {
		content: context.content,
		start_datetime_utc: context.start_datetime_utc,
		end_datetime_utc: context.end_datetime_utc,
		priority: context.priority,
		community_name: communityName,
		tags,
		relevance_score: relevanceScore,
	};
}

export function formatCommunityContextsText(
	contexts: CommunityContextResponse[],
	options: { includeRelevanceScore?: boolean } = {},
): string {
	const { includeRelevanceScore = true } = options;

	return contexts
		.map((context) => {
			const tagsText = context.tags.length > 0 ? context.tags.join(", ") : "None";
			const lines = [
				`Community Name: ${context.community_name}`,
				`Content: ${context.content}`,
				`Tags: ${tagsText}`,
			];

			if (includeRelevanceScore) {
				const relevanceScore = context.relevance_score;
				const relevanceText = Number.isFinite(relevanceScore) ? relevanceScore.toFixed(2) : "N/A";
				lines.push(`Relevance Score: ${relevanceText}`);
			}

			lines.push("****");
			return lines.join("\n");
		})
		.join("\n\n");
}

export async function getRandomCommunityContextsText(count: number): Promise<string> {
	const randomCommunityContexts: CommunityContextResponse[] =
		await getRandomCommunityContexts(count);

	return formatCommunityContextsText(randomCommunityContexts, { includeRelevanceScore: false });
}

export async function getAllCommunityContextsText(jwt?: string): Promise<string> {
	const contexts = await getAllCommunityContexts(jwt);
	return formatCommunityContextsText(contexts, { includeRelevanceScore: false });
}

export async function getAllCommunityContextsTextForContext(
	context: RequestDbContext,
): Promise<string> {
	const contexts = await getAllCommunityContextsForContext(context);
	return formatCommunityContextsText(contexts, { includeRelevanceScore: false });
}

export async function getRandomCommunityContexts(
	count: number,
): Promise<CommunityContextResponse[]> {
	if (!Number.isInteger(count) || count < 0) {
		throw new Error("count must be a non-negative integer");
	}

	if (count === 0) {
		return [];
	}

	const { data, error } = await supabaseClient.from("community_contexts").select(
		`content,
      start_datetime_utc,
      end_datetime_utc,
      priority,
      communities(name),
      community_context_tag_mappings(community_context_tags(name))`,
	);

	if (error) {
		throw error;
	}

	if (!data || data.length === 0) {
		return [];
	}

	const rows = data as unknown as CommunityContextRow[];
	const shuffled = fisherYatesShuffle(rows);
	const randomSelection = shuffled.slice(0, Math.min(count, shuffled.length));

	return randomSelection
		.sort((left, right) => right.priority - left.priority)
		.map(mapCommunityContextRow);
}

export async function getAllCommunityContexts(jwt?: string): Promise<CommunityContextResponse[]> {
	const supabase = jwt ? getSupabaseClient(jwt) : supabaseClient;
	const contextsSupabase = getServiceRoleClient() ?? supabase;

	const { data, error } = await contextsSupabase
		.from("community_contexts")
		.select(
			`content,
      start_datetime_utc,
      end_datetime_utc,
      priority,
      communities(name),
      community_context_tag_mappings(community_context_tags(name))`,
		)
		.order("priority", { ascending: false });

	if (error) {
		throw error;
	}

	if (!data || data.length === 0) {
		return [];
	}

	const rows = data as unknown as CommunityContextRow[];
	return rows.map(mapCommunityContextRow);
}

export async function getAllCommunityContextsForContext(
	context: RequestDbContext,
): Promise<CommunityContextResponse[]> {
	const contextsSupabase = getServiceRoleClient() ?? context.supabase;

	const { data, error } = await contextsSupabase
		.from("community_contexts")
		.select(
			`content,
      start_datetime_utc,
      end_datetime_utc,
      priority,
      communities(name),
      community_context_tag_mappings(community_context_tags(name))`,
		)
		.order("priority", { ascending: false });

	if (error) {
		throw error;
	}

	if (!data || data.length === 0) {
		return [];
	}

	const rows = data as unknown as CommunityContextRow[];
	return rows.map(mapCommunityContextRow);
}

export async function getRelevantCommunityContexts(
	imageId: string,
	count: number,
	jwt?: string,
): Promise<CommunityContextResponse[]> {
	if (!Number.isInteger(count) || count < 0) {
		throw new Error("count must be a non-negative integer");
	}

	if (count === 0) {
		return [];
	}

	const supabase = jwt ? getSupabaseClient(jwt) : supabaseClient;
	const contextsSupabase = getServiceRoleClient() ?? supabase;

	const { data: imageRow, error: imageError } = await supabase
		.from("images")
		.select("embedding")
		.eq("id", imageId)
		.maybeSingle();

	if (imageError) {
		throw imageError;
	}

	const normalizedImageEmbedding = normalizeEmbedding(imageRow?.embedding);

	if (!normalizedImageEmbedding) {
		throw new Error(`Image embedding not found for imageId ${imageId}`);
	}

	const { data: contextRows, error: contextError } = await contextsSupabase
		.from("community_contexts")
		.select(
			`content,
      embedding,
      start_datetime_utc,
      end_datetime_utc,
      priority,
      communities(name),
      community_context_tag_mappings(community_context_tags(name))`,
		)
		.not("embedding", "is", null);

	if (contextError) {
		throw contextError;
	}

	const rows = (contextRows ?? []) as unknown as CommunityContextRow[];

	const withEmbeddings = rows
		.map((row) => {
			const normalized = normalizeEmbedding(row.embedding);
			return normalized ? { row, embedding: normalized } : null;
		})
		.filter((item): item is { row: CommunityContextRow; embedding: number[] } => item !== null);

	const scored = withEmbeddings
		.map((item) => {
			const similarity = cosineSimilarity(normalizedImageEmbedding, item.embedding);
			return { row: item.row, similarity };
		})
		.filter((item) => item.similarity !== null)
		.sort((a, b) => {
			if (b.similarity! !== a.similarity!) {
				return (b.similarity ?? 0) - (a.similarity ?? 0);
			}
			return b.row.priority - a.row.priority;
		})
		.slice(0, Math.min(count, withEmbeddings.length))
		.map((item) => mapCommunityContextRow(item.row, item.similarity ?? null));

	if (scored.length === 0) {
		console.warn("No relevant community contexts found", {
			totalRows: rows.length,
			withEmbeddings: withEmbeddings.length,
			imageId,
			usedServiceRole: contextsSupabase !== supabase,
		});
	}

	return scored;
}

export async function getRelevantCommunityContextsForContext(
	imageId: string,
	count: number,
	context: RequestDbContext,
): Promise<CommunityContextResponse[]> {
	if (!Number.isInteger(count) || count < 0) {
		throw new Error("count must be a non-negative integer");
	}

	if (count === 0) {
		return [];
	}

	const contextsSupabase = getServiceRoleClient() ?? context.supabase;

	const { data: imageRow, error: imageError } = await context.supabase
		.from("images")
		.select("embedding")
		.eq("id", imageId)
		.maybeSingle();

	if (imageError) {
		throw imageError;
	}

	const normalizedImageEmbedding = normalizeEmbedding(imageRow?.embedding);

	if (!normalizedImageEmbedding) {
		throw new Error(`Image embedding not found for imageId ${imageId}`);
	}

	const { data: contextRows, error: contextError } = await contextsSupabase
		.from("community_contexts")
		.select(
			`content,
      embedding,
      start_datetime_utc,
      end_datetime_utc,
      priority,
      communities(name),
      community_context_tag_mappings(community_context_tags(name))`,
		)
		.not("embedding", "is", null);

	if (contextError) {
		throw contextError;
	}

	const rows = (contextRows ?? []) as unknown as CommunityContextRow[];

	const withEmbeddings = rows
		.map((row) => {
			const normalized = normalizeEmbedding(row.embedding);
			return normalized ? { row, embedding: normalized } : null;
		})
		.filter((item): item is { row: CommunityContextRow; embedding: number[] } => item !== null);

	const scored = withEmbeddings
		.map((item) => {
			const similarity = cosineSimilarity(normalizedImageEmbedding, item.embedding);
			return { row: item.row, similarity };
		})
		.filter((item) => item.similarity !== null)
		.sort((a, b) => {
			if (b.similarity! !== a.similarity!) {
				return (b.similarity ?? 0) - (a.similarity ?? 0);
			}
			return b.row.priority - a.row.priority;
		})
		.slice(0, Math.min(count, withEmbeddings.length))
		.map((item) => mapCommunityContextRow(item.row, item.similarity ?? null));

	if (scored.length === 0) {
		console.warn("No relevant community contexts found", {
			totalRows: rows.length,
			withEmbeddings: withEmbeddings.length,
			imageId,
			usedServiceRole: contextsSupabase !== context.supabase,
		});
	}

	return scored;
}

export async function getRelevantCommunityContextsText(
	imageId: string,
	count: number,
	jwt?: string,
): Promise<string> {
	const contexts = await getRelevantCommunityContexts(imageId, count, jwt);
	return formatCommunityContextsText(contexts);
}

function fisherYatesShuffle<T>(input: T[]): T[] {
	const result = [...input];

	for (let index = result.length - 1; index > 0; index -= 1) {
		const swapIndex = Math.floor(Math.random() * (index + 1));
		const temp = result[index];
		result[index] = result[swapIndex];
		result[swapIndex] = temp;
	}

	return result;
}

function cosineSimilarity(
	left: number[] | null | undefined,
	right: number[] | null | undefined,
): number | null {
	if (!left || !right || left.length === 0 || right.length === 0 || left.length !== right.length) {
		return null;
	}

	let dot = 0;
	let leftMagnitude = 0;
	let rightMagnitude = 0;

	for (let index = 0; index < left.length; index += 1) {
		const l = left[index];
		const r = right[index];
		dot += l * r;
		leftMagnitude += l * l;
		rightMagnitude += r * r;
	}

	const denominator = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude);

	if (denominator === 0) {
		return null;
	}

	return dot / denominator;
}

function normalizeEmbedding(raw: unknown): number[] | null {
	if (Array.isArray(raw)) {
		const numbers = raw.map((value) => Number(value)).filter((value) => Number.isFinite(value));
		return numbers.length > 0 ? numbers : null;
	}

	if (raw && ArrayBuffer.isView(raw as ArrayBufferView)) {
		const numbers = Array.from(raw as ArrayLike<number>).filter((value) => Number.isFinite(value));
		return numbers.length > 0 ? numbers : null;
	}

	if (typeof raw === "string") {
		let trimmed = raw.trim();

		if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
			trimmed = trimmed.slice(1);
		}

		if (trimmed.endsWith("]") || trimmed.endsWith("}")) {
			trimmed = trimmed.slice(0, -1);
		}

		const numbers = trimmed
			.split(",")
			.map((part) => Number(part.trim()))
			.filter((value) => Number.isFinite(value));

		return numbers.length > 0 ? numbers : null;
	}

	return null;
}
