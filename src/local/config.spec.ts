import { createHash } from "node:crypto";
import { describe, expect, it, jest } from "@jest/globals";

// Stand-ins for the course bundle's digests. No real course value appears in any test.
const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const courseRef = "coursecoursecourse00";
const courseKey = "sk-course-key-that-must-never-be-used";
jest.mock("./course-denylist", () => ({
	COURSE_SECRET_SHA256: new Set([sha("sk-course-key-that-must-never-be-used")]),
	COURSE_PROJECT_REF_SHA256: new Set([sha("coursecoursecourse00")]),
	COURSE_HOST_SHA256: new Set([sha("api.course-host.example")]),
}));

import { isCourseDomain, loadLocalConfig, verifyLocalProject } from "./config";

const ref = "abcdefghijklmnopqrst";
const jwt = (payload: Record<string, unknown>) =>
	`h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
const valid = () => ({
	NONCHALANT_LOCAL_DEV: "true",
	HOST: "127.0.0.1",
	PORT: "4020",
	LOCAL_SUPABASE_PROJECT_REF: ref,
	SUPABASE_URL: `https://${ref}.supabase.co`,
	SUPABASE_ANON_KEY: jwt({ role: "anon", ref }),
	SUPABASE_SERVICE_ROLE_KEY: jwt({ role: "service_role", ref }),
	OPENAI_API_KEY: "sk-my-own-key",
	GOOGLE_AI_API_KEY: "my-own-gemini-key",
});
const refuses = (overrides: Record<string, string | undefined>, pattern: RegExp) =>
	expect(() => loadLocalConfig({ ...valid(), ...overrides })).toThrow(pattern);

describe("local configuration guard", () => {
	it("accepts a complete configuration for the approved project with safe defaults", () => {
		const config = loadLocalConfig(valid());
		expect(config.projectRef).toBe(ref);
		expect(config.publicApiUrl.origin).toBe("http://127.0.0.1:4020");
		expect(config.bucket).toBe("nonchalant-local-images");
		expect([...config.allowedOrigins]).toEqual(["http://localhost:3000", "http://127.0.0.1:3000"]);
		expect(config.allowedImageHosts.size).toBe(0);
		expect(config.allowPaidLlmCalls).toBe(false);
		expect(config.signedUrlTtlSeconds).toBe(300);
	});

	it("requires the explicit local flag", () => {
		refuses({ NONCHALANT_LOCAL_DEV: undefined }, /NONCHALANT_LOCAL_DEV=true/);
		refuses({ NONCHALANT_LOCAL_DEV: "1" }, /NONCHALANT_LOCAL_DEV=true/);
	});

	it("only binds to loopback", () => {
		for (const HOST of [undefined, "0.0.0.0", "192.168.1.5", "::"]) {
			refuses({ HOST }, /HOST must be 127\.0\.0\.1/);
		}
		expect(loadLocalConfig({ ...valid(), HOST: "localhost" }).projectRef).toBe(ref);
	});

	it("refuses any Supabase project other than the approved one", () => {
		refuses({ SUPABASE_URL: "https://zzzzzzzzzzzzzzzzzzzz.supabase.co" }, /exactly https/);
		refuses({ SUPABASE_URL: `http://${ref}.supabase.co` }, /exactly https/);
		refuses({ SUPABASE_URL: "https://api.course-host.example" }, /exactly https/);
		refuses({ LOCAL_SUPABASE_PROJECT_REF: undefined }, /LOCAL_SUPABASE_PROJECT_REF is required/);
		refuses({ LOCAL_SUPABASE_PROJECT_REF: "not a ref" }, /must be a project ref/);
	});

	it("refuses the course projects even when they are the approved ref", () => {
		refuses(
			{ LOCAL_SUPABASE_PROJECT_REF: courseRef, SUPABASE_URL: `https://${courseRef}.supabase.co` },
			/course project/,
		);
	});

	it("checks that legacy JWT keys belong to the approved project and role", () => {
		refuses({ SUPABASE_ANON_KEY: jwt({ role: "anon", ref: "otherotherotherother" }) },
			/different Supabase project/);
		refuses({ SUPABASE_ANON_KEY: jwt({ role: "service_role", ref }) }, /wrong role/);
		refuses({ SUPABASE_SERVICE_ROLE_KEY: jwt({ role: "anon", ref }) }, /wrong role/);
		refuses({ SUPABASE_ANON_KEY: "not-a-key" }, /not a recognized/);
	});

	it("accepts new-format keys only in their own slot", () => {
		expect(loadLocalConfig({ ...valid(), SUPABASE_ANON_KEY: "sb_publishable_x",
			SUPABASE_SERVICE_ROLE_KEY: "sb_secret_y" }).projectRef).toBe(ref);
		refuses({ SUPABASE_ANON_KEY: "sb_secret_y" }, /must be a publishable/);
		refuses({ SUPABASE_SERVICE_ROLE_KEY: "sb_publishable_x" }, /must be a secret/);
		refuses({ SUPABASE_ANON_KEY: "sb_publishable_x", SUPABASE_SERVICE_ROLE_KEY: "sb_publishable_x" },
			/must be a secret/);
	});

	it("refuses course credentials for every provider and Supabase key", () => {
		for (const name of ["OPENAI_API_KEY", "GOOGLE_AI_API_KEY", "XAI_API_KEY", "SUPABASE_ANON_KEY",
			"SUPABASE_SERVICE_ROLE_KEY"]) {
			refuses({ [name]: courseKey }, /course credential/);
		}
	});

	it("refuses hosted queues and course integrations", () => {
		for (const name of ["CAPTION_JOBS_QUEUE_URL", "BASE_DOMAIN", "SIDECHAT_BEARER_TOKEN",
			"STUDENT_BRAIN_API_URL", "SLACK_BOT_TOKEN", "AWS_ACCESS_KEY_ID", "SST_STAGE"]) {
			refuses({ [name]: "set" }, /must not be set/);
		}
	});

	it("needs both provider keys only when paid AI calls are allowed", () => {
		expect(loadLocalConfig({ ...valid(), OPENAI_API_KEY: undefined }).allowPaidLlmCalls).toBe(false);
		refuses({ LOCAL_ALLOW_PAID_LLM_CALLS: "true", OPENAI_API_KEY: undefined }, /OPENAI_API_KEY/);
		refuses({ LOCAL_ALLOW_PAID_LLM_CALLS: "true", GOOGLE_AI_API_KEY: "" }, /GOOGLE_AI_API_KEY/);
		expect(loadLocalConfig({ ...valid(), LOCAL_ALLOW_PAID_LLM_CALLS: "true" }).allowPaidLlmCalls)
			.toBe(true);
	});

	it("keeps public URLs and browser origins on loopback", () => {
		refuses({ LOCAL_PUBLIC_API_URL: "http://192.168.1.5:4020" }, /LOCAL_PUBLIC_API_URL/);
		refuses({ LOCAL_PUBLIC_API_URL: "https://127.0.0.1:4020" }, /LOCAL_PUBLIC_API_URL/);
		refuses({ LOCAL_PUBLIC_API_URL: "http://127.0.0.1:4020/api" }, /origin only/);
		refuses({ LOCAL_ALLOWED_ORIGINS: "https://evil.example" }, /LOCAL_ALLOWED_ORIGINS/);
	});

	it("only allowlists public host names that are not course hosts", () => {
		const config = loadLocalConfig({ ...valid(), LOCAL_ALLOWED_IMAGE_URL_HOSTS: " Images.Example.com ," });
		expect([...config.allowedImageHosts]).toEqual(["images.example.com"]);
		refuses({ LOCAL_ALLOWED_IMAGE_URL_HOSTS: "10.0.0.1" }, /public host names/);
		refuses({ LOCAL_ALLOWED_IMAGE_URL_HOSTS: "https://x.example.com" }, /public host names/);
		refuses({ LOCAL_ALLOWED_IMAGE_URL_HOSTS: "images.almostcrackd.ai" }, /course hosts/);
		refuses({ LOCAL_ALLOWED_IMAGE_URL_HOSTS: "api.course-host.example" }, /course hosts/);
	});

	it("recognizes course domains, including subdomains and hashed hosts", () => {
		expect(isCourseDomain("images.crackd.ai")).toBe(true);
		expect(isCourseDomain("CRACKD.AI.")).toBe(true);
		expect(isCourseDomain("api.course-host.example")).toBe(true);
		expect(isCourseDomain("notcrackd.ai")).toBe(false);
	});

	it("parses model overrides and rejects malformed or chained ones", () => {
		const config = loadLocalConfig({ ...valid(), LOCAL_MODEL_OVERRIDES: " gemini-2.5-flash = gemini-3.8-flash " });
		expect([...config.modelOverrides]).toEqual([["gemini-2.5-flash", "gemini-3.8-flash"]]);
		expect(loadLocalConfig(valid()).modelOverrides.size).toBe(0);
		for (const value of ["gemini-2.5-flash", "a=b=c", "Gemini=x", "a=a", "x=y,x=z", "a=b,b=c", "a=../b"]) {
			refuses({ LOCAL_MODEL_OVERRIDES: value }, /LOCAL_MODEL_OVERRIDES/);
		}
	});

	it("parses the documented overrides for the configured humor-flavor pipelines", () => {
		const documented = "gemini-2.5-flash=gemini-3.5-flash,gpt-5-2025-08-07=gpt-5.5-2026-04-23";
		expect([...loadLocalConfig({ ...valid(), LOCAL_MODEL_OVERRIDES: documented }).modelOverrides]).toEqual([
			["gemini-2.5-flash", "gemini-3.5-flash"],
			["gpt-5-2025-08-07", "gpt-5.5-2026-04-23"],
		]);
		// Spaces and a trailing comma are tolerated; ids must stay lowercase provider model ids.
		const spaced = " gemini-2.5-flash = gemini-3.5-flash , gpt-5-2025-08-07=gpt-5.5-2026-04-23 ,";
		expect(loadLocalConfig({ ...valid(), LOCAL_MODEL_OVERRIDES: spaced }).modelOverrides.size).toBe(2);
		refuses({ LOCAL_MODEL_OVERRIDES: "gpt-5-2025-08-07=GPT-5.5" }, /LOCAL_MODEL_OVERRIDES/);
		refuses({ LOCAL_MODEL_OVERRIDES: "gpt-5-2025-08-07=gpt-5.5-2026-04-23;x=y" }, /LOCAL_MODEL_OVERRIDES/);
	});

	it("validates numeric settings and the bucket name", () => {
		refuses({ LOCAL_WORKER_CONCURRENCY: "0" }, /LOCAL_WORKER_CONCURRENCY/);
		refuses({ LOCAL_SIGNED_URL_TTL_SECONDS: "99999" }, /LOCAL_SIGNED_URL_TTL_SECONDS/);
		refuses({ LOCAL_STORAGE_BUCKET: "Bad Bucket" }, /LOCAL_STORAGE_BUCKET/);
		refuses({ LOCAL_IMAGE_DEDUP: "global" }, /LOCAL_IMAGE_DEDUP/);
	});

	it("defaults model calls to 90 seconds and two attempts per step, within limits", () => {
		const config = loadLocalConfig(valid());
		expect(config.modelTimeoutSeconds).toBe(90);
		expect(config.transientRetryAttempts).toBe(2);
		const custom = loadLocalConfig({ ...valid(), LOCAL_MODEL_TIMEOUT_SECONDS: "120",
			LOCAL_TRANSIENT_RETRY_ATTEMPTS: "3" });
		expect([custom.modelTimeoutSeconds, custom.transientRetryAttempts]).toEqual([120, 3]);
		refuses({ LOCAL_MODEL_TIMEOUT_SECONDS: "0" }, /LOCAL_MODEL_TIMEOUT_SECONDS/);
		refuses({ LOCAL_MODEL_TIMEOUT_SECONDS: "601" }, /LOCAL_MODEL_TIMEOUT_SECONDS/);
		refuses({ LOCAL_TRANSIENT_RETRY_ATTEMPTS: "6" }, /LOCAL_TRANSIENT_RETRY_ATTEMPTS/);
	});
});

describe("approved project check", () => {
	const config = loadLocalConfig(valid());
	const respond = (settings: number, bucket: number, body: unknown = { public: false }) => {
		const calls: string[] = [];
		const fetchImpl = (async (url: string) => {
			calls.push(url);
			return url.includes("/auth/")
				? new Response("{}", { status: settings })
				: new Response(JSON.stringify(body), { status: bucket });
		}) as unknown as typeof fetch;
		return { calls, fetchImpl };
	};

	it("contacts only the approved project and passes for a private bucket", async () => {
		const { calls, fetchImpl } = respond(200, 200);
		await verifyLocalProject(config, valid(), fetchImpl);
		expect(calls).toEqual([
			`https://${ref}.supabase.co/auth/v1/settings`,
			`https://${ref}.supabase.co/storage/v1/bucket/nonchalant-local-images`,
		]);
	});

	it("fails when a key is rejected, the bucket is missing or the bucket is public", async () => {
		await expect(verifyLocalProject(config, valid(), respond(401, 200).fetchImpl))
			.rejects.toThrow(/SUPABASE_ANON_KEY was not accepted/);
		await expect(verifyLocalProject(config, valid(), respond(200, 403).fetchImpl))
			.rejects.toThrow(/SUPABASE_SERVICE_ROLE_KEY was not accepted/);
		await expect(verifyLocalProject(config, valid(), respond(200, 404).fetchImpl))
			.rejects.toThrow(/local:create-bucket/);
		await expect(verifyLocalProject(config, valid(), respond(200, 200, { public: true }).fetchImpl))
			.rejects.toThrow(/must be private/);
	});
});
