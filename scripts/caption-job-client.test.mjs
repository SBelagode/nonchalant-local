import assert from "node:assert/strict";
import { test } from "node:test";
import { waitForCaptionJob } from "./caption-job-client.mjs";

const response = (status, body) => ({
	status,
	ok: status >= 200 && status < 300,
	json: async () => body,
});
const options = {
	apiUrl: "https://api.example.test",
	jobId: "job-1",
	accessToken: "old",
	wait: async () => {},
};

test("polls through pending work and returns the final result", async () => {
	const results = [
		response(200, { status: "queued" }),
		response(200, { status: "running" }),
		response(200, { status: "completed", captionIds: ["caption"] }),
	];
	const requests = [];
	const result = await waitForCaptionJob({
		...options,
		fetchImpl: async (url, init) => {
			requests.push({ url, init });
			return results.shift();
		},
	});
	assert.deepEqual(result.captionIds, ["caption"]);
	assert.equal(requests.length, 3);
	assert.ok(
		requests.every(
			({ url, init }) => url.endsWith("/pipeline/caption-job/job-1") && !init.method,
		),
	);
});

test("refreshes expired credentials while continuing to poll the same job", async () => {
	let calls = 0;
	const result = await waitForCaptionJob({
		...options,
		refreshToken: async () => "new",
		fetchImpl: async (_url, init) => {
			calls += 1;
			if (calls === 1) return response(401);
			assert.equal(init.headers.Authorization, "Bearer new");
			return response(200, { status: "failed", errors: [{ message: "failed" }] });
		},
	});
	assert.equal(result.status, "failed");
});

test("retries transient status errors without resubmitting generation", async () => {
	const results = [response(503), response(429), response(200, { status: "partially_completed" })];
	assert.equal(
		(await waitForCaptionJob({ ...options, fetchImpl: async () => results.shift() })).status,
		"partially_completed",
	);
});

test("reports the still-running job when local polling times out", async () => {
	await assert.rejects(waitForCaptionJob({ ...options, timeoutMs: 0 }), /job-1.*continues/);
});

test("fails on inaccessible jobs without continuing to poll", async () => {
	await assert.rejects(
		waitForCaptionJob({ ...options, fetchImpl: async () => response(404) }),
		/404/,
	);
});
