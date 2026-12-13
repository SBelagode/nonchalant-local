// LOCAL DEVELOPMENT ONLY. Creates the private image bucket in the approved project.
// Images only, 20 MB per file, never public. Refuses to touch an existing public bucket.
import { LocalConfigError, loadLocalConfig } from "../src/local/config.ts";

try {
	const config = loadLocalConfig();
	const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
	const headers = { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
	const base = `${config.supabaseUrl}/storage/v1/bucket`;
	const existing = await fetch(`${base}/${config.bucket}`, { headers, signal: AbortSignal.timeout(10_000) });
	if (existing.ok) {
		const bucket = await existing.json();
		if (bucket.public !== false) throw new LocalConfigError(`Bucket "${config.bucket}" exists and is PUBLIC. Make it private in the dashboard.`);
		console.log(`Bucket "${config.bucket}" already exists and is private. Nothing changed.`);
		process.exit(0);
	}
	await existing.body?.cancel();
	const created = await fetch(base, {
		method: "POST",
		headers,
		signal: AbortSignal.timeout(10_000),
		body: JSON.stringify({
			id: config.bucket,
			name: config.bucket,
			public: false,
			file_size_limit: 20 * 1024 * 1024,
			allowed_mime_types: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/heic", "image/heif"],
		}),
	});
	if (!created.ok) throw new LocalConfigError(`Bucket creation failed (HTTP ${created.status}).`);
	console.log(`Created private bucket "${config.bucket}" in project ${config.projectRef}.`);
} catch (error) {
	console.error(`Bucket not created: ${error instanceof LocalConfigError ? error.message : error?.name}`);
	process.exit(1);
}
