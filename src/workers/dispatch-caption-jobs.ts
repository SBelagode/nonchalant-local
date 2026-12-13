import { dispatchCaptionJobs } from "../utils/caption-job-dispatch";

export async function handler() {
	await dispatchCaptionJobs();
}
