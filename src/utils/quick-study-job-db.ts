import type { QuickStudyJobDb } from "../types/quick-study-jobs";
import { createCaptionJobDb } from "./caption-job-db";

// The API authenticates submissions with the caller's JWT. As with caption jobs,
// workers retain the actor ID and use backend credentials, never saved user JWTs.
export function createQuickStudyJobDb(): QuickStudyJobDb {
	return createCaptionJobDb() as unknown as QuickStudyJobDb;
}
