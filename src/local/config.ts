// LOCAL DEVELOPMENT ONLY. Reads and validates the configuration of the local Nonchalant API.
// The server refuses to start unless every check passes, so a typo or a copied course
// credential can never reach the course's Supabase projects, AWS or other hosted services.
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { COURSE_HOST_SHA256, COURSE_PROJECT_REF_SHA256, COURSE_SECRET_SHA256 } from "./course-denylist.ts";

export type LocalConfig = {
	supabaseUrl: string;
	projectRef: string;
	publicApiUrl: URL;
	bucket: string;
	allowedOrigins: Set<string>;
	allowedImageHosts: Set<string>;
	allowPaidLlmCalls: boolean;
	workerConcurrency: number;
	// Longest a single model call may take before it is abandoned (LOCAL_MODEL_TIMEOUT_SECONDS).
	modelTimeoutSeconds: number;
	// Attempts per step for rate limits, overloads and timeouts (LOCAL_TRANSIENT_RETRY_ATTEMPTS).
	transientRetryAttempts: number;
	signedUrlTtlSeconds: number;
	dedupe: "per-user" | "off";
	// provider_model_id -> replacement provider_model_id (LOCAL_MODEL_OVERRIDES)
	modelOverrides: Map<string, string>;
};

export class LocalConfigError extends Error {}

type Env = Record<string, string | undefined>;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
// Public course domains. Their images and APIs are hosted services, so they are never fetched.
const courseDomains = ["crackd.ai", "almostcrackd.ai"];

export const isLocalMode = (env: Env = process.env) => env.NONCHALANT_LOCAL_DEV === "true";

export function isCourseDomain(hostname: string) {
	const host = hostname.toLowerCase().replace(/\.$/, "");
	return (
		courseDomains.some((domain) => host === domain || host.endsWith(`.${domain}`)) ||
		COURSE_HOST_SHA256.has(sha256(host))
	);
}

function fail(message: string): never {
	throw new LocalConfigError(message);
}

function required(env: Env, name: string) {
	const value = env[name]?.trim();
	if (!value) fail(`${name} is required.`);
	return value;
}

function jwtPayload(key: string): Record<string, unknown> | null {
	const parts = key.split(".");
	if (parts.length !== 3) return null;
	try {
		return JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
	} catch {
		return null;
	}
}

// Legacy JWT keys name their project and role, so they are checked offline. New-format keys
// are checked against the approved project at startup (see verifyLocalProject).
function checkSupabaseKey(name: string, key: string, role: "anon" | "service_role", ref: string) {
	if (COURSE_SECRET_SHA256.has(sha256(key))) fail(`${name} is a course credential. Use your own.`);
	if (key.startsWith("sb_publishable_")) {
		if (role !== "anon") fail(`${name} must be a secret (service role) key, not a publishable key.`);
		return;
	}
	if (key.startsWith("sb_secret_")) {
		if (role !== "service_role") fail(`${name} must be a publishable (anon) key, not a secret key.`);
		return;
	}
	const payload = jwtPayload(key);
	if (!payload) fail(`${name} is not a recognized Supabase key.`);
	if (payload.role !== role) fail(`${name} has the wrong role for this setting.`);
	if (payload.ref !== ref) fail(`${name} belongs to a different Supabase project.`);
}

function loopbackUrl(name: string, value: string) {
	if (!URL.canParse(value)) fail(`${name} must be a URL.`);
	const url = new URL(value);
	if (url.protocol !== "http:" || !loopbackHosts.has(url.hostname)) {
		fail(`${name} must be an http://127.0.0.1 or http://localhost address.`);
	}
	if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
		fail(`${name} must be an origin only, with no path.`);
	}
	return url;
}

const positiveInteger = (name: string, value: string | undefined, fallback: number, max: number) => {
	if (value === undefined || value === "") return fallback;
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) fail(`${name} must be 1 to ${max}.`);
	return parsed;
};

export function loadLocalConfig(env: Env = process.env): LocalConfig {
	if (!isLocalMode(env)) fail("NONCHALANT_LOCAL_DEV=true is required to run this local copy.");

	// Hosted queues and course integrations are never used locally.
	for (const name of [
		"CAPTION_JOBS_QUEUE_URL",
		"QUICK_STUDY_JOBS_QUEUE_URL",
		"MATRIX_JOBS_QUEUE_URL",
		"BASE_DOMAIN",
		"SIDECHAT_BEARER_TOKEN",
		"STUDENT_BRAIN_API_URL",
		"STUDENT_BRAIN_CLIENT_SECRET",
		"SLACK_BOT_TOKEN",
		"NONCHALANT_API_URL",
		"NONCHALANT_CLIENT_SECRET",
		"AWS_ACCESS_KEY_ID",
		"AWS_PROFILE",
		"SST_STAGE",
	]) {
		if (env[name]) fail(`${name} must not be set for local development.`);
	}

	const host = env.HOST ?? env.NITRO_HOST;
	if (!host || !loopbackHosts.has(host)) fail("HOST must be 127.0.0.1 so the API is not exposed.");

	const projectRef = required(env, "LOCAL_SUPABASE_PROJECT_REF");
	if (!/^[a-z0-9]{20}$/.test(projectRef)) fail("LOCAL_SUPABASE_PROJECT_REF must be a project ref.");
	if (COURSE_PROJECT_REF_SHA256.has(sha256(projectRef))) {
		fail("LOCAL_SUPABASE_PROJECT_REF is a course project. Use your own development project.");
	}
	const supabaseUrl = required(env, "SUPABASE_URL").replace(/\/+$/, "");
	if (supabaseUrl !== `https://${projectRef}.supabase.co`) {
		fail("SUPABASE_URL must be exactly https://<LOCAL_SUPABASE_PROJECT_REF>.supabase.co.");
	}
	checkSupabaseKey("SUPABASE_ANON_KEY", required(env, "SUPABASE_ANON_KEY"), "anon", projectRef);
	checkSupabaseKey(
		"SUPABASE_SERVICE_ROLE_KEY",
		required(env, "SUPABASE_SERVICE_ROLE_KEY"),
		"service_role",
		projectRef,
	);
	if (env.SUPABASE_ANON_KEY === env.SUPABASE_SERVICE_ROLE_KEY) {
		fail("SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY must differ.");
	}

	for (const name of ["OPENAI_API_KEY", "GOOGLE_AI_API_KEY", "XAI_API_KEY", "MACHINE_JWT_SECRET"]) {
		const value = env[name]?.trim();
		if (value && COURSE_SECRET_SHA256.has(sha256(value))) {
			fail(`${name} is a course credential. Use your own.`);
		}
	}
	const allowPaidLlmCalls = env.LOCAL_ALLOW_PAID_LLM_CALLS === "true";
	if (allowPaidLlmCalls) {
		required(env, "OPENAI_API_KEY");
		required(env, "GOOGLE_AI_API_KEY");
	}

	const publicApiUrl = loopbackUrl(
		"LOCAL_PUBLIC_API_URL",
		env.LOCAL_PUBLIC_API_URL ?? `http://127.0.0.1:${env.PORT ?? env.NITRO_PORT ?? "4020"}`,
	);
	const allowedOrigins = new Set(
		(env.LOCAL_ALLOWED_ORIGINS ?? "http://localhost:3000,http://127.0.0.1:3000")
			.split(",")
			.map((origin) => origin.trim())
			.filter(Boolean)
			.map((origin) => loopbackUrl("LOCAL_ALLOWED_ORIGINS", origin).origin),
	);

	const allowedImageHosts = new Set<string>();
	for (const entry of (env.LOCAL_ALLOWED_IMAGE_URL_HOSTS ?? "").split(",")) {
		const hostname = entry.trim().toLowerCase();
		if (!hostname) continue;
		if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(hostname) || isIP(hostname)) {
			fail("LOCAL_ALLOWED_IMAGE_URL_HOSTS must list public host names, not IPs or URLs.");
		}
		if (isCourseDomain(hostname)) fail("LOCAL_ALLOWED_IMAGE_URL_HOSTS cannot include course hosts.");
		allowedImageHosts.add(hostname);
	}

	const modelOverrides = new Map<string, string>();
	for (const entry of (env.LOCAL_MODEL_OVERRIDES ?? "").split(",")) {
		if (!entry.trim()) continue;
		const [from, to, extra] = entry.split("=").map((part) => part.trim());
		const valid = (id: string | undefined) => Boolean(id) && /^[a-z0-9][a-z0-9.-]{1,80}$/.test(id);
		if (extra !== undefined || !valid(from) || !valid(to) || from === to) {
			fail("LOCAL_MODEL_OVERRIDES must look like gemini-2.5-flash=gemini-3.8-flash (comma-separated).");
		}
		if (modelOverrides.has(from)) fail(`LOCAL_MODEL_OVERRIDES lists ${from} twice.`);
		modelOverrides.set(from, to);
	}
	for (const to of modelOverrides.values()) {
		if (modelOverrides.has(to)) fail("LOCAL_MODEL_OVERRIDES cannot chain one replacement into another.");
	}

	const bucket = env.LOCAL_STORAGE_BUCKET ?? "nonchalant-local-images";
	if (!/^[a-z0-9][a-z0-9-]{2,62}$/.test(bucket)) fail("LOCAL_STORAGE_BUCKET is not a valid name.");
	const dedupe = env.LOCAL_IMAGE_DEDUP ?? "per-user";
	if (dedupe !== "per-user" && dedupe !== "off") fail("LOCAL_IMAGE_DEDUP must be per-user or off.");

	return {
		supabaseUrl,
		projectRef,
		publicApiUrl,
		bucket,
		allowedOrigins,
		allowedImageHosts,
		allowPaidLlmCalls,
		workerConcurrency: positiveInteger("LOCAL_WORKER_CONCURRENCY", env.LOCAL_WORKER_CONCURRENCY, 4, 16),
		modelTimeoutSeconds: positiveInteger(
			"LOCAL_MODEL_TIMEOUT_SECONDS",
			env.LOCAL_MODEL_TIMEOUT_SECONDS,
			90,
			600,
		),
		transientRetryAttempts: positiveInteger(
			"LOCAL_TRANSIENT_RETRY_ATTEMPTS",
			env.LOCAL_TRANSIENT_RETRY_ATTEMPTS,
			2,
			5,
		),
		signedUrlTtlSeconds: positiveInteger(
			"LOCAL_SIGNED_URL_TTL_SECONDS",
			env.LOCAL_SIGNED_URL_TTL_SECONDS,
			300,
			3600,
		),
		dedupe: dedupe as LocalConfig["dedupe"],
		modelOverrides,
	};
}

// Requests are refused until the startup checks in plugins/local-dev.ts have passed.
let ready = false;
export const localReady = () => ready;
export function markLocalReady() {
	ready = true;
}

let cached: LocalConfig | null = null;
export function localConfig() {
	cached ??= loadLocalConfig();
	return cached;
}
export function resetLocalConfigForTests() {
	cached = null;
}

// Online check, only against the approved project: the anon key must be accepted by that
// project's Auth API, and the service role key must see the private image bucket.
export async function verifyLocalProject(
	config: LocalConfig,
	env: Env = process.env,
	fetchImpl: typeof fetch = fetch,
) {
	const settings = await fetchImpl(`${config.supabaseUrl}/auth/v1/settings`, {
		headers: { apikey: env.SUPABASE_ANON_KEY ?? "" },
		signal: AbortSignal.timeout(10_000),
	});
	await settings.body?.cancel();
	if (!settings.ok) fail("SUPABASE_ANON_KEY was not accepted by the approved project.");

	const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY ?? "";
	const bucket = await fetchImpl(`${config.supabaseUrl}/storage/v1/bucket/${config.bucket}`, {
		headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
		signal: AbortSignal.timeout(10_000),
	});
	if (bucket.status === 400 || bucket.status === 404) {
		await bucket.body?.cancel();
		fail(`Storage bucket "${config.bucket}" was not found. Run npm run local:create-bucket.`);
	}
	if (!bucket.ok) {
		await bucket.body?.cancel();
		fail("SUPABASE_SERVICE_ROLE_KEY was not accepted by the approved project.");
	}
	const details = (await bucket.json()) as { public?: boolean };
	if (details.public !== false) fail(`Storage bucket "${config.bucket}" must be private.`);
}
