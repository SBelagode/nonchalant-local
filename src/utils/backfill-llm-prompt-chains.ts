import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
	requireServiceRoleAuditUserId,
	withInsertAuditFields,
	withUpdateAuditFields,
} from "./audit-fields.ts";

type BackfillRow = {
	id: string;
	caption_request_id: number | string | null;
	humor_flavor_id: number | string | null;
	llm_prompt_chain_id: number | string | null;
};

type GroupState = {
	key: string;
	captionRequestId: string;
	humorFlavorId: string;
	needsBackfill: boolean;
	chainIds: Set<string>;
};

type ScanStats = {
	scannedRows: number;
	skippedMissingData: number;
};

const DEFAULT_BATCH_SIZE = 200;

function resolveBatchSize(batchSize: number) {
	const batchSizeEnv = Number.parseInt(process.env.LLM_PROMPT_CHAIN_BACKFILL_BATCH_SIZE ?? "", 10);
	if (Number.isFinite(batchSizeEnv) && batchSizeEnv > 0) {
		return batchSizeEnv;
	}

	return Number.isInteger(batchSize) && batchSize > 0 ? batchSize : DEFAULT_BATCH_SIZE;
}

function buildGroupKey(captionRequestId: string, humorFlavorId: string) {
	return `${captionRequestId}:${humorFlavorId}`;
}

function getOrCreateGroup(
	groups: Map<string, GroupState>,
	captionRequestId: string,
	humorFlavorId: string,
) {
	const key = buildGroupKey(captionRequestId, humorFlavorId);
	const existing = groups.get(key);
	if (existing) {
		return existing;
	}

	const group: GroupState = {
		key,
		captionRequestId,
		humorFlavorId,
		needsBackfill: false,
		chainIds: new Set<string>(),
	};
	groups.set(key, group);
	return group;
}

async function scanTableForGroups(
	supabase: SupabaseClient,
	tableName: "captions" | "llm_model_responses",
	batchSize: number,
	groups: Map<string, GroupState>,
) {
	let lastId: string | null = null;
	const stats: ScanStats = {
		scannedRows: 0,
		skippedMissingData: 0,
	};

	while (true) {
		let query = supabase
			.from(tableName)
			.select("id, caption_request_id, humor_flavor_id, llm_prompt_chain_id")
			.not("caption_request_id", "is", null)
			.not("humor_flavor_id", "is", null)
			.order("id", { ascending: true })
			.limit(batchSize);

		if (lastId) {
			query = query.gt("id", lastId);
		}

		const { data, error } = await query;

		if (error) {
			throw error;
		}

		const rows = (data ?? []) as BackfillRow[];

		if (rows.length === 0) {
			break;
		}

		for (const row of rows) {
			stats.scannedRows += 1;

			if (row.caption_request_id == null || row.humor_flavor_id == null) {
				stats.skippedMissingData += 1;
				continue;
			}

			const captionRequestId = String(row.caption_request_id);
			const humorFlavorId = String(row.humor_flavor_id);

			const group = getOrCreateGroup(groups, captionRequestId, humorFlavorId);

			if (row.llm_prompt_chain_id == null) {
				group.needsBackfill = true;
			} else {
				group.chainIds.add(String(row.llm_prompt_chain_id));
			}
		}

		lastId = rows[rows.length - 1]?.id ?? lastId;
	}

	return stats;
}

async function createPromptChain(
	supabase: SupabaseClient,
	captionRequestId: string,
	createdByUserId: string,
) {
	const { data, error } = await supabase
		.from("llm_prompt_chains")
		.insert(
			withInsertAuditFields(
				{
					caption_request_id: captionRequestId,
				},
				createdByUserId,
			),
		)
		.select("id")
		.single();

	if (error) {
		throw error;
	}

	if (!data?.id) {
		throw new Error(`Failed to create llm_prompt_chain for caption_request_id=${captionRequestId}`);
	}

	return data.id;
}

async function updateCaptionsForGroup(
	supabase: SupabaseClient,
	captionRequestId: string,
	humorFlavorId: string,
	chainId: string | number,
	modifiedByUserId: string,
) {
	const { error } = await supabase
		.from("captions")
		.update(
			withUpdateAuditFields(
				{
					llm_prompt_chain_id: chainId,
				},
				modifiedByUserId,
			),
		)
		.eq("caption_request_id", captionRequestId)
		.eq("humor_flavor_id", humorFlavorId)
		.is("llm_prompt_chain_id", null);

	if (error) {
		throw error;
	}
}

async function updateResponsesForGroup(
	supabase: SupabaseClient,
	captionRequestId: string,
	humorFlavorId: string,
	chainId: string | number,
	modifiedByUserId: string,
) {
	const { error } = await supabase
		.from("llm_model_responses")
		.update(
			withUpdateAuditFields(
				{
					llm_prompt_chain_id: chainId,
				},
				modifiedByUserId,
			),
		)
		.eq("caption_request_id", captionRequestId)
		.eq("humor_flavor_id", humorFlavorId)
		.is("llm_prompt_chain_id", null);

	if (error) {
		throw error;
	}
}

export async function backfillLlmPromptChains(batchSize = DEFAULT_BATCH_SIZE) {
	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for llm_prompt_chains backfill");
	}

	const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY);
	const auditUserId = await requireServiceRoleAuditUserId(supabase);
	const batchSizeToUse = resolveBatchSize(batchSize);

	const groups = new Map<string, GroupState>();

	const captionStats = await scanTableForGroups(supabase, "captions", batchSizeToUse, groups);
	const responseStats = await scanTableForGroups(
		supabase,
		"llm_model_responses",
		batchSizeToUse,
		groups,
	);

	const groupsToProcess = Array.from(groups.values()).filter((group) => group.needsBackfill);

	let processedGroups = 0;
	let createdChains = 0;
	let reusedChains = 0;
	let skippedAmbiguous = 0;
	const failedGroups: string[] = [];

	for (const group of groupsToProcess) {
		try {
			let chainId: string | number;

			if (group.chainIds.size > 1) {
				skippedAmbiguous += 1;
				console.warn(
					`Skipping ${group.key} due to multiple chain ids: ${Array.from(group.chainIds).join(
						", ",
					)}`,
				);
				continue;
			}

			if (group.chainIds.size === 1) {
				chainId = Array.from(group.chainIds)[0];
				reusedChains += 1;
			} else {
				chainId = await createPromptChain(supabase, group.captionRequestId, auditUserId);
				createdChains += 1;
			}

			await updateCaptionsForGroup(
				supabase,
				group.captionRequestId,
				group.humorFlavorId,
				chainId,
				auditUserId,
			);
			await updateResponsesForGroup(
				supabase,
				group.captionRequestId,
				group.humorFlavorId,
				chainId,
				auditUserId,
			);

			processedGroups += 1;
			console.log(
				`Backfilled ${group.key} -> llm_prompt_chains.id=${chainId} (${group.chainIds.size === 1 ? "reuse" : "new"})`,
			);
		} catch (error) {
			failedGroups.push(group.key);
			console.error(`Failed to backfill ${group.key}:`, error);
		}
	}

	console.log("\n\nBackfill complete.");
	console.log(`Caption rows scanned: ${captionStats.scannedRows}.`);
	console.log(`Response rows scanned: ${responseStats.scannedRows}.`);
	console.log(
		`Skipped missing data: ${captionStats.skippedMissingData + responseStats.skippedMissingData}.`,
	);
	console.log(`Groups processed: ${processedGroups}.`);
	console.log(`Chains created: ${createdChains}.`);
	console.log(`Chains reused: ${reusedChains}.`);
	console.log(`Groups skipped (ambiguous): ${skippedAmbiguous}.`);

	if (failedGroups.length > 0) {
		throw new Error(`Failed to backfill groups: ${failedGroups.join(", ")}`);
	}
}
