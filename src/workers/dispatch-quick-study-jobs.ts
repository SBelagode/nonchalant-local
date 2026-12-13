import { dispatchQuickStudyJobs } from "../utils/quick-study-job-dispatch";

export async function handler() {
	await dispatchQuickStudyJobs();
}
