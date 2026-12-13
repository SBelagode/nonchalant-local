// LOCAL DEVELOPMENT ONLY. Checks .env.local without printing any secret value.
// Offline checks first; then, only if they pass, the approved project is contacted to confirm
// the keys belong to it and the private bucket exists. No AI provider is contacted.
import { LocalConfigError, loadLocalConfig, verifyLocalProject } from "../src/local/config.ts";

const present = (name) => (process.env[name]?.trim() ? "set" : "not set");
const keyKind = (name) => {
	const value = process.env[name] ?? "";
	if (value.startsWith("sb_publishable_")) return "publishable key";
	if (value.startsWith("sb_secret_")) return "secret key";
	return value.split(".").length === 3 ? "legacy JWT key" : "unrecognized";
};

try {
	const config = loadLocalConfig();
	console.log("Offline checks passed.");
	console.log(`  Supabase project: ${config.projectRef} (approved)`);
	console.log(`  SUPABASE_ANON_KEY: ${keyKind("SUPABASE_ANON_KEY")}`);
	console.log(`  SUPABASE_SERVICE_ROLE_KEY: ${keyKind("SUPABASE_SERVICE_ROLE_KEY")} (backend only)`);
	console.log(`  OPENAI_API_KEY: ${present("OPENAI_API_KEY")}, GOOGLE_AI_API_KEY: ${present("GOOGLE_AI_API_KEY")}`);
	console.log(`  API: ${config.publicApiUrl.origin}; browser origins: ${[...config.allowedOrigins].join(", ")}`);
	console.log(`  Bucket: ${config.bucket}; paid AI calls: ${config.allowPaidLlmCalls ? "ON" : "off"}`);
	await verifyLocalProject(config);
	console.log("Online check passed: both keys belong to the approved project, and the bucket is private.");
} catch (error) {
	console.error(`Configuration problem: ${error instanceof LocalConfigError ? error.message : error?.name}`);
	process.exit(1);
}
