import { createClient } from "@supabase/supabase-js";
import type { CaptionJobsDatabase } from "../types/caption-jobs";

export function createCaptionJobDb() {
	const url = process.env.SUPABASE_URL;
	const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
	if (!url || !key)
		throw new Error("Caption jobs require SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
	return createClient<CaptionJobsDatabase>(url, key, {
		auth: { persistSession: false, autoRefreshToken: false },
		global: {
			fetch: (input, init) =>
				fetch(input, {
					...init,
					signal: init?.signal
						? AbortSignal.any([init.signal, AbortSignal.timeout(15_000)])
						: AbortSignal.timeout(15_000),
				}),
		},
	});
}

export type CaptionJobDb = ReturnType<typeof createCaptionJobDb>;
