// Local model replacement and unavailable-model memory.
//
// LOCAL_MODEL_OVERRIDES maps a configured provider model to a replacement, for example
// "gemini-2.5-flash=gemini-3.8-flash", without editing prompts, flavors or steps. The
// replacement must have its own llm_models row (same provider), so that job snapshots and
// llm_model_responses.llm_model_id record the model that actually ran. If it has none, the
// override fails closed with a clear error instead of misattributing results.
//
// A model the provider reports as not found is remembered for a while, so later steps fail
// immediately as permanent errors instead of calling the provider again.
import type { RequestSupabaseClient } from "../utils/request-db-context";
import { isLocalMode, localConfig } from "./config";

export type ModelRow = {
	id: number;
	provider_model_id: string;
	llm_provider_id: number;
	[column: string]: unknown;
};

const resolved = new Map<string, ModelRow>();
export function clearModelOverrideCache() {
	resolved.clear();
}

export function activeModelOverrides(): Map<string, string> {
	return isLocalMode() ? localConfig().modelOverrides : new Map();
}

// Returns the model to run and whether it differs from the configured one.
export async function resolveModelOverride(
	model: ModelRow,
	supabase: Pick<RequestSupabaseClient, "from">,
	overrides: Map<string, string> = activeModelOverrides(),
): Promise<{ model: ModelRow; overridden: boolean }> {
	const target = overrides.get(model.provider_model_id);
	if (!target) return { model, overridden: false };
	const key = `${model.llm_provider_id}:${target}`;
	let replacement = resolved.get(key);
	if (!replacement) {
		const { data, error } = await supabase
			.from("llm_models")
			.select()
			.eq("provider_model_id", target)
			.eq("llm_provider_id", model.llm_provider_id)
			.order("id")
			.limit(1)
			.maybeSingle();
		if (error) throw error;
		if (!data) {
			throw Object.assign(
				new Error(
					`Model override ${model.provider_model_id} -> ${target} has no llm_models row for that ` +
						"provider. Add one (proposed-migrations/033) or choose a model that has a row.",
				),
				{ statusCode: 400, isRetryable: false },
			);
		}
		replacement = data as ModelRow;
		resolved.set(key, replacement);
	}
	return { model: replacement, overridden: true };
}

const UNAVAILABLE_FOR_MS = 15 * 60 * 1000;
const unavailable = new Map<string, number>();

export function rememberUnavailableModel(provider: string, modelId: string, now = Date.now()) {
	unavailable.set(`${provider}:${modelId}`, now + UNAVAILABLE_FOR_MS);
}

export function assertModelAvailable(provider: string, modelId: string, now = Date.now()) {
	const until = unavailable.get(`${provider}:${modelId}`);
	if (until === undefined) return;
	if (until <= now) {
		unavailable.delete(`${provider}:${modelId}`);
		return;
	}
	throw Object.assign(
		new Error(`${provider} model ${modelId} was recently reported unavailable; not calling it again`),
		{ statusCode: 404, isRetryable: false },
	);
}

export function clearUnavailableModels() {
	unavailable.clear();
}

// A provider 404 means the model does not exist for this account; anything else may pass.
export function isModelNotFound(error: unknown) {
	const candidate = error as { statusCode?: number; isRetryable?: boolean } | null;
	return candidate?.statusCode === 404;
}
