import { setTimeout as sleep } from "node:timers/promises";

export async function waitForCaptionJob({
	apiUrl,
	jobId,
	accessToken,
	refreshToken,
	fetchImpl = fetch,
	wait = sleep,
	timeoutMs = 60 * 60 * 1000,
	pollIntervalMs = 3000,
}) {
	const url = `${apiUrl.replace(/\/+$/, "")}/pipeline/caption-job/${encodeURIComponent(jobId)}`;
	const deadline = Date.now() + timeoutMs;
	let token = accessToken;
	while (Date.now() < deadline) {
		let response;
		try {
			response = await fetchImpl(url, {
				headers: { Authorization: `Bearer ${token}` },
				signal: AbortSignal.timeout(30_000),
			});
		} catch {
			await wait(pollIntervalMs);
			continue;
		}
		if (response.status === 401) {
			await response.body?.cancel();
			token = await refreshToken();
			await wait(pollIntervalMs);
			continue;
		}
		if (response.status === 429 || response.status >= 500) {
			await response.body?.cancel();
			await wait(pollIntervalMs);
			continue;
		}
		if (!response.ok)
			throw new Error(`Caption job ${jobId} status request failed with ${response.status}`);
		const job = await response.json();
		if (["completed", "failed", "partially_completed"].includes(job.status)) return job;
		if (!["queued", "running"].includes(job.status))
			throw new Error(`Unexpected status for caption job ${jobId}: ${job.status}`);
		await wait(pollIntervalMs);
	}
	throw new Error(
		`Stopped waiting for caption job ${jobId}. The job continues; retrieve its status at ${url}.`,
	);
}
