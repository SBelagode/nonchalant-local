import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	getAuditUserIdFromJwt,
	requireServiceRoleAuditUserId,
	withUpdateAuditFields,
} from "./audit-fields.ts";
import { embedText } from "./embeddings.ts";

const supabaseClient = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);

async function saveCommunityContextEmbedding(
	supabase: SupabaseClient,
	communityContextId: number,
	content: string | null,
	modifiedByUserId: string,
) {
	if (!content || content.trim().length === 0) {
		throw new Error("Community context content is empty; cannot generate embedding");
	}

	const embedding = await embedText(content);

	const { error: updateError } = await supabase
		.from("community_contexts")
		.update(
			withUpdateAuditFields(
				{
					embedding,
				},
				modifiedByUserId,
			),
		)
		.eq("id", communityContextId);

	if (updateError) {
		throw updateError;
	}
}

async function updateCommunityContextEmbeddingBase(
	supabase: SupabaseClient,
	communityContextId: number,
	modifiedByUserId: string,
) {
	const { data, error } = await supabase
		.from("community_contexts")
		.select("content")
		.eq("id", communityContextId)
		.maybeSingle();

	if (error) {
		throw error;
	}

	if (!data) {
		throw new Error(`Community context not found with id ${communityContextId}`);
	}

	const { content } = data;
	await saveCommunityContextEmbedding(supabase, communityContextId, content, modifiedByUserId);
}

export async function updateCommunityContextEmbedding(jwt: string, communityContextId: number) {
	try {
		const userId = await getAuditUserIdFromJwt(jwt);

		await supabaseClient.auth.setSession({
			access_token: jwt,
			refresh_token: "",
		});

		await updateCommunityContextEmbeddingBase(supabaseClient, communityContextId, userId);
	} catch (err) {
		console.error("Error updating community context embedding:", err);
		throw err;
	}
}
// TODO(anthony): Change to accept jwt; allow admin panel to call backfill with user (12-09-2025)
// Currently functional, but not secure for public use (uses service role key)
export async function backfillCommunityContextEmbeddings(batchSize = 20) {
	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for internal embedding backfill");
	}

	const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY);
	const auditUserId = await requireServiceRoleAuditUserId(supabase);
	const batchSizeToUse = Number.isInteger(batchSize) && batchSize > 0 ? batchSize : 20;

	let processedCount = 0;
	const failedIds: number[] = [];

	while (true) {
		const { data, error } = await supabase
			.from("community_contexts")
			.select("id, content")
			.is("embedding", null)
			.order("id", { ascending: true })
			.limit(batchSizeToUse);

		if (error) {
			throw error;
		}

		const contexts = data ?? [];

		if (contexts.length === 0) {
			break;
		}

		for (const context of contexts) {
			try {
				await saveCommunityContextEmbedding(supabase, context.id, context.content, auditUserId);
				processedCount += 1;
				console.log(`Backfilled community_contexts.id=${context.id}`);
			} catch (err) {
				failedIds.push(context.id);
				console.error(`Failed to backfill community_contexts.id=${context.id}:`, err);
			}
		}
	}

	console.log(`\n\nBackfill complete. Processed ${processedCount} community contexts.\n`);

	if (failedIds.length > 0) {
		throw new Error(
			`Failed to backfill embeddings for community_contexts rows: ${failedIds.join(", ")}`,
		);
	}
}
