import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireServiceRoleAuditUserId, withUpdateAuditFields } from "./audit-fields.ts";

type LlmModelResponseRow = {
	id: string;
	humor_flavor_id: number | null;
	llm_model_id: number | null;
	llm_system_prompt: string | null;
	llm_user_prompt: string | null;
	humor_flavor_step_id: number | null;
};

type HumorFlavorStepRow = {
	id: number;
	humor_flavor_id: number;
	llm_model_id: number;
	llm_system_prompt: string | null;
	llm_user_prompt: string | null;
};

type CachedStep = HumorFlavorStepRow & {
	normalized_system_prompt: string;
	normalized_user_prompt: string;
};

const DEFAULT_BATCH_SIZE = 200;

const PLACEHOLDER_TOKEN = "__PROMPT_PLACEHOLDER__";
const RANDOM_BLOCK_TOKEN = "__PROMPT_RANDOM_BLOCK__";

function resolveBatchSize(batchSize: number) {
	const batchSizeEnv = Number.parseInt(process.env.LLM_RESPONSE_STEP_BACKFILL_BATCH_SIZE ?? "", 10);
	if (Number.isFinite(batchSizeEnv) && batchSizeEnv > 0) {
		return batchSizeEnv;
	}

	return Number.isInteger(batchSize) && batchSize > 0 ? batchSize : DEFAULT_BATCH_SIZE;
}

function normalizePrompt(value: string | null) {
	return (value ?? "").replace(/\r\n/g, "\n").trim();
}

function escapeRegex(value: string) {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildPromptRegex(template: string) {
	let working = template;
	working = working.replace(
		/\$\{startRandomizeLines\}[\s\S]*?\$\{endRandomizeLines\}/g,
		RANDOM_BLOCK_TOKEN,
	);
	working = working.replace(/\$\{[^}]+\}/g, PLACEHOLDER_TOKEN);

	let pattern = escapeRegex(working);
	pattern = pattern.replace(new RegExp(escapeRegex(RANDOM_BLOCK_TOKEN), "g"), "[\\s\\S]*?");
	pattern = pattern.replace(new RegExp(escapeRegex(PLACEHOLDER_TOKEN), "g"), "[\\s\\S]*?");

	return new RegExp(`^\\s*${pattern}\\s*$`);
}

async function fetchHumorFlavorSteps(supabase: SupabaseClient, humorFlavorId: number) {
	const { data, error } = await supabase
		.from("humor_flavor_steps")
		.select("id, humor_flavor_id, llm_model_id, llm_system_prompt, llm_user_prompt")
		.eq("humor_flavor_id", humorFlavorId)
		.order("order_by", { ascending: true });

	if (error) {
		throw error;
	}

	return (data ?? []).map((step) => ({
		...step,
		normalized_system_prompt: normalizePrompt(step.llm_system_prompt),
		normalized_user_prompt: normalizePrompt(step.llm_user_prompt),
	})) as CachedStep[];
}

function getPromptMatcher(matcherCache: Map<number, RegExp | null>, step: CachedStep) {
	if (matcherCache.has(step.id)) {
		return matcherCache.get(step.id) ?? null;
	}

	if (!step.normalized_user_prompt) {
		matcherCache.set(step.id, null);
		return null;
	}

	const matcher = buildPromptRegex(step.normalized_user_prompt);
	matcherCache.set(step.id, matcher);
	return matcher;
}

function findStepForResponse(
	response: LlmModelResponseRow,
	steps: CachedStep[],
	matcherCache: Map<number, RegExp | null>,
) {
	const normalizedSystemPrompt = normalizePrompt(response.llm_system_prompt);
	const normalizedUserPrompt = normalizePrompt(response.llm_user_prompt);

	const candidates = steps.filter((step) => {
		if (step.llm_model_id !== response.llm_model_id) {
			return false;
		}
		if (!normalizedSystemPrompt || !step.normalized_system_prompt) {
			return false;
		}
		return step.normalized_system_prompt === normalizedSystemPrompt;
	});

	if (candidates.length === 1) {
		return { match: candidates[0], status: "matched" as const };
	}

	if (candidates.length > 1 && normalizedUserPrompt) {
		const promptMatches = candidates.filter((step) => {
			const matcher = getPromptMatcher(matcherCache, step);
			if (!matcher) {
				return false;
			}
			return matcher.test(normalizedUserPrompt);
		});

		if (promptMatches.length === 1) {
			return { match: promptMatches[0], status: "matched" as const };
		}

		if (promptMatches.length > 1) {
			return { match: null, status: "ambiguous" as const };
		}
	}

	if (candidates.length > 1) {
		return { match: null, status: "ambiguous" as const };
	}

	return { match: null, status: "no-match" as const };
}

async function updateResponseStepId(
	supabase: SupabaseClient,
	responseId: string,
	stepId: number,
	modifiedByUserId: string,
) {
	const { error } = await supabase
		.from("llm_model_responses")
		.update(
			withUpdateAuditFields(
				{
					humor_flavor_step_id: stepId,
				},
				modifiedByUserId,
			),
		)
		.eq("id", responseId)
		.is("humor_flavor_step_id", null);

	if (error) {
		throw error;
	}
}

export async function backfillLlmModelResponseSteps(batchSize = DEFAULT_BATCH_SIZE) {
	if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
		throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for llm_model_responses backfill");
	}

	const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY);
	const auditUserId = await requireServiceRoleAuditUserId(supabase);
	const batchSizeToUse = resolveBatchSize(batchSize);

	const stepsCache = new Map<number, CachedStep[]>();
	const matcherCache = new Map<number, RegExp | null>();

	let processedCount = 0;
	let updatedCount = 0;
	let skippedMissingData = 0;
	let skippedNoMatch = 0;
	let skippedAmbiguous = 0;
	const failedIds: string[] = [];
	let lastId: string | null = null;

	while (true) {
		let query = supabase
			.from("llm_model_responses")
			.select(
				"id, humor_flavor_id, llm_model_id, llm_system_prompt, llm_user_prompt, humor_flavor_step_id",
			)
			.is("humor_flavor_step_id", null)
			.not("humor_flavor_id", "is", null)
			.order("id", { ascending: true })
			.limit(batchSizeToUse);

		if (lastId) {
			query = query.gt("id", lastId);
		}

		const { data, error } = await query;

		if (error) {
			throw error;
		}

		const responses = (data ?? []) as LlmModelResponseRow[];

		if (responses.length === 0) {
			break;
		}

		for (const response of responses) {
			processedCount += 1;

			try {
				if (!response.humor_flavor_id || !response.llm_model_id || !response.llm_system_prompt) {
					skippedMissingData += 1;
					continue;
				}

				let steps = stepsCache.get(response.humor_flavor_id);
				if (!steps) {
					steps = await fetchHumorFlavorSteps(supabase, response.humor_flavor_id);
					stepsCache.set(response.humor_flavor_id, steps);
				}

				const result = findStepForResponse(response, steps, matcherCache);

				if (result.status === "matched" && result.match) {
					await updateResponseStepId(supabase, response.id, result.match.id, auditUserId);
					updatedCount += 1;
					console.log(
						`Backfilled llm_model_responses.id=${response.id} -> humor_flavor_steps.id=${result.match.id}`,
					);
				} else if (result.status === "ambiguous") {
					skippedAmbiguous += 1;
					console.warn(`Ambiguous match for llm_model_responses.id=${response.id}`);
				} else {
					skippedNoMatch += 1;
					console.warn(`No match for llm_model_responses.id=${response.id}`);
				}
			} catch (err) {
				failedIds.push(response.id);
				console.error(`Failed to backfill llm_model_responses.id=${response.id}:`, err);
			}
		}

		lastId = responses[responses.length - 1]?.id ?? lastId;
	}

	console.log("\n\nBackfill complete.");
	console.log(`Processed ${processedCount} llm_model_responses.`);
	console.log(`Updated ${updatedCount} llm_model_responses.`);
	console.log(`Skipped missing data: ${skippedMissingData}.`);
	console.log(`Skipped no match: ${skippedNoMatch}.`);
	console.log(`Skipped ambiguous: ${skippedAmbiguous}.`);

	if (failedIds.length > 0) {
		throw new Error(
			`Failed to backfill humor_flavor_step_id for llm_model_responses ids: ${failedIds.join(", ")}`,
		);
	}
}
