/* eslint-disable @typescript-eslint/no-explicit-any */
// Regression tests for LOCAL_MODEL_OVERRIDES resolution and the unavailable-model memory, using
// the model ids of the configured humor-flavor pipelines (see README, "Model overrides").
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

let mockLocal = true;
let mockOverrides = new Map<string, string>();
jest.mock("./config", () => ({
	isLocalMode: () => mockLocal,
	localConfig: () => ({ modelOverrides: mockOverrides }),
}));

import {
	activeModelOverrides,
	assertModelAvailable,
	clearModelOverrideCache,
	clearUnavailableModels,
	isModelNotFound,
	rememberUnavailableModel,
	resolveModelOverride,
} from "./model-overrides";

// Rows as restored from the teaching data (llm_providers: 1 OpenAI, 2 Google).
const OPENAI = 1;
const GOOGLE = 2;
const rows = [
	{ id: 1, llm_provider_id: OPENAI, provider_model_id: "gpt-4.1-2025-04-14" },
	{ id: 14, llm_provider_id: GOOGLE, provider_model_id: "gemini-2.5-flash" },
	{ id: 16, llm_provider_id: OPENAI, provider_model_id: "gpt-5-2025-08-07" },
	{ id: 19, llm_provider_id: GOOGLE, provider_model_id: "gemini-3.5-flash" },
	{ id: 20, llm_provider_id: OPENAI, provider_model_id: "gpt-5.5-2026-04-23" },
];
const row = (id: number) => rows.find((r) => r.id === id) as any;
const DOCUMENTED = new Map([
	["gemini-2.5-flash", "gemini-3.5-flash"],
	["gpt-5-2025-08-07", "gpt-5.5-2026-04-23"],
]);

// A minimal stand-in for supabase.from("llm_models")...maybeSingle() that records its filters.
function fakeDb(table = rows, error: unknown = null) {
	const lookups: [string, unknown][][] = [];
	const from = jest.fn((name: string) => {
		expect(name).toBe("llm_models");
		const filters: [string, unknown][] = [];
		const builder: any = {
			select: () => builder,
			eq: (column: string, value: unknown) => {
				filters.push([column, value]);
				return builder;
			},
			order: () => builder,
			limit: () => builder,
			maybeSingle: async () => {
				lookups.push(filters);
				if (error) return { data: null, error };
				const data = table.find((r: any) => filters.every(([c, v]) => r[c] === v)) ?? null;
				return { data, error: null };
			},
		};
		return builder;
	});
	return { supabase: { from } as any, lookups, from };
}

beforeEach(() => {
	mockLocal = true;
	mockOverrides = new Map();
	clearModelOverrideCache();
	clearUnavailableModels();
});

describe("model override resolution", () => {
	it("maps the deprecated OpenAI model to its OpenAI replacement row", async () => {
		const db = fakeDb();
		const result = await resolveModelOverride(row(16), db.supabase, DOCUMENTED);
		expect(result).toEqual({ model: row(20), overridden: true });
		expect(db.lookups).toEqual([
			[
				["provider_model_id", "gpt-5.5-2026-04-23"],
				["llm_provider_id", OPENAI],
			],
		]);
	});

	it("maps the retired Gemini model to its Google replacement row", async () => {
		const result = await resolveModelOverride(row(14), fakeDb().supabase, DOCUMENTED);
		expect(result).toEqual({ model: row(19), overridden: true });
	});

	it("leaves models without an override untouched and does not query", async () => {
		const db = fakeDb();
		const result = await resolveModelOverride(row(1), db.supabase, DOCUMENTED);
		expect(result).toEqual({ model: row(1), overridden: false });
		expect(db.from).not.toHaveBeenCalled();
	});

	it("never resolves to a row from a different provider (fails closed instead)", async () => {
		// The replacement id exists only under Google, so an OpenAI step must not run it.
		const misfiled = [{ id: 99, llm_provider_id: GOOGLE, provider_model_id: "gpt-5.5-2026-04-23" }];
		const db = fakeDb(misfiled);
		await expect(resolveModelOverride(row(16), db.supabase, DOCUMENTED)).rejects.toMatchObject({
			statusCode: 400,
			isRetryable: false,
			message: expect.stringContaining("gpt-5-2025-08-07 -> gpt-5.5-2026-04-23 has no llm_models row"),
		});
	});

	it("fails closed when the replacement has no llm_models row at all", async () => {
		const overrides = new Map([["gemini-2.5-flash", "gemini-3.8-flash"]]);
		await expect(resolveModelOverride(row(14), fakeDb().supabase, overrides)).rejects.toMatchObject({
			statusCode: 400,
			isRetryable: false,
		});
	});

	it("passes database errors through unchanged and caches nothing on failure", async () => {
		const dbError = { code: "PGRST301", message: "JWT expired" };
		await expect(resolveModelOverride(row(16), fakeDb(rows, dbError).supabase, DOCUMENTED)).rejects.toBe(dbError);
		const db = fakeDb();
		await resolveModelOverride(row(16), db.supabase, DOCUMENTED);
		expect(db.lookups).toHaveLength(1);
	});

	it("looks a replacement row up once and reuses it, per provider", async () => {
		const db = fakeDb();
		await resolveModelOverride(row(16), db.supabase, DOCUMENTED);
		await resolveModelOverride(row(16), db.supabase, DOCUMENTED);
		await resolveModelOverride(row(14), db.supabase, DOCUMENTED);
		expect(db.lookups).toHaveLength(2);
	});

	it("uses the configured overrides only in local mode", () => {
		mockOverrides = DOCUMENTED;
		expect(activeModelOverrides()).toBe(DOCUMENTED);
		mockLocal = false;
		expect(activeModelOverrides().size).toBe(0);
	});
});

describe("unavailable-model memory", () => {
	const now = 1_000_000;
	const FIFTEEN_MINUTES = 15 * 60 * 1000;

	it("blocks a model the provider reported as not found, as a permanent 404", () => {
		rememberUnavailableModel("OpenAI", "gpt-5-2025-08-07", now);
		let thrown: any;
		try {
			assertModelAvailable("OpenAI", "gpt-5-2025-08-07", now + 1);
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toMatchObject({ statusCode: 404, isRetryable: false });
		expect(thrown.message).toBe(
			"OpenAI model gpt-5-2025-08-07 was recently reported unavailable; not calling it again",
		);
	});

	it("does not block the replacement model or the same id at another provider", () => {
		rememberUnavailableModel("OpenAI", "gpt-5-2025-08-07", now);
		expect(() => assertModelAvailable("OpenAI", "gpt-5.5-2026-04-23", now)).not.toThrow();
		expect(() => assertModelAvailable("Google", "gpt-5-2025-08-07", now)).not.toThrow();
	});

	it("forgets the model after 15 minutes", () => {
		rememberUnavailableModel("Google", "gemini-2.5-flash", now);
		expect(() => assertModelAvailable("Google", "gemini-2.5-flash", now + FIFTEEN_MINUTES - 1)).toThrow();
		expect(() => assertModelAvailable("Google", "gemini-2.5-flash", now + FIFTEEN_MINUTES)).not.toThrow();
		// Expired entries are removed, so the model is callable again afterwards too.
		expect(() => assertModelAvailable("Google", "gemini-2.5-flash", now)).not.toThrow();
	});

	it("remembers only 404s: deprecation is remembered, a 503 overload is not", () => {
		const deprecated = Object.assign(new Error("The model gpt-5-2025-08-07 has been deprecated"), {
			statusCode: 404,
			isRetryable: false,
		});
		const highDemand = Object.assign(new Error("This model is currently experiencing high demand"), {
			statusCode: 503,
			isRetryable: true,
		});
		expect(isModelNotFound(deprecated)).toBe(true);
		expect(isModelNotFound(highDemand)).toBe(false);
		expect(isModelNotFound({ statusCode: 429 })).toBe(false);
		expect(isModelNotFound(new Error("network"))).toBe(false);
		expect(isModelNotFound(null)).toBe(false);
	});
});
