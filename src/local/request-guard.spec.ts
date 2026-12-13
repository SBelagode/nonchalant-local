import { describe, expect, it, jest } from "@jest/globals";
import { guardLocalRequest } from "./request-guard";

jest.mock("@aws-sdk/client-sqs", () => ({
	SQSClient: jest.fn(() => { throw new Error("SQS must not be used locally"); }),
	SendMessageBatchCommand: jest.fn(),
}));
import { dispatchCaptionJobs } from "../utils/caption-job-dispatch";
import { LocalCaptionWorker, setLocalCaptionWorker } from "./caption-worker";

const config = {
	publicApiUrl: new URL("http://127.0.0.1:4020"),
	allowedOrigins: new Set(["http://localhost:3000"]),
};
const job = "/pipeline/caption-job/00000000-0000-4000-8000-000000000001";
const check = (request: Partial<Parameters<typeof guardLocalRequest>[0]>, ready = true) =>
	guardLocalRequest({ method: "GET", path: job, host: "127.0.0.1:4020", ...request }, config, ready);

describe("local request guard", () => {
	it("allows the routes Funnybone uses, from loopback hosts", () => {
		for (const [method, path] of [
			["POST", "/pipeline/generate-presigned-url"],
			["POST", "/pipeline/upload-image-from-url"],
			["POST", "/pipeline/generate-captions"],
			["GET", job],
			["GET", "/pipeline/image-generation-state/00000000-0000-4000-8000-000000000001"],
			["GET", `/local-images/content/${"a".repeat(64)}`],
		]) {
			expect(check({ method, path })).toMatchObject({ ok: true });
		}
		expect(check({ host: "localhost:4020" })).toMatchObject({ ok: true });
	});

	it("hides every other route, including admin, study and machine-token routes", () => {
		for (const [method, path] of [
			["POST", "/auth/token"],
			["POST", "/pipeline/quick-study-job"],
			["POST", "/pipeline/matrix-jobs"],
			["POST", "/notifications/post-slack-message"],
			["GET", "/studies"],
			["GET", "/pipeline/generate-captions"],
			["POST", job],
		]) {
			expect(check({ method, path })).toEqual({ ok: false, status: 404, message: "Not found" });
		}
	});

	it("refuses other Host headers, which blocks DNS-rebinding pages", () => {
		for (const host of [undefined, "evil.example:4020", "127.0.0.1:80", "192.168.1.5:4020"]) {
			expect(check({ host })).toMatchObject({ ok: false, status: 421 });
		}
	});

	it("allows browser calls only from configured origins and answers preflights", () => {
		expect(check({ origin: "http://localhost:3000" })).toEqual({ ok: true,
			corsOrigin: "http://localhost:3000", preflight: false });
		expect(check({ origin: "https://evil.example" })).toMatchObject({ ok: false, status: 403 });
		expect(check({ origin: "null" })).toMatchObject({ ok: false, status: 403 });
		expect(check({ method: "OPTIONS", path: "/pipeline/generate-captions",
			origin: "http://localhost:3000" })).toMatchObject({ ok: true, preflight: true });
		// The Funnybone server action calls without an Origin and still needs a user JWT.
		expect(check({})).toEqual({ ok: true, corsOrigin: null, preflight: false });
	});

	it("refuses requests until the startup checks pass", () => {
		expect(check({}, false)).toMatchObject({ ok: false, status: 503 });
	});
});

describe("local dispatch", () => {
	it("reserves tasks in the database and hands them to the worker, never to SQS", async () => {
		process.env.CAPTION_JOBS_DISPATCH = "local";
		const processed: string[] = [];
		const worker = new LocalCaptionWorker({ processTask: async (id) => { processed.push(id); },
			reserve: async () => [], concurrency: 2 });
		const rpc = jest.fn(async () => ({ data: [{ task_id: "t1" }, { task_id: "t2" }], error: null }));
		// job-1 was created by the local API (it carries contextSnapshots).
		const from = () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({
			data: { id: "job-1", request: { contextSnapshots: {} } }, error: null }) }) }) });
		try {
			setLocalCaptionWorker(worker);
			worker.start();
			await dispatchCaptionJobs("job-1", { rpc, from } as never);
			await worker.idle();
			expect(rpc).toHaveBeenCalledWith("dispatch_caption_generation_tasks", { p_job_id: "job-1" });
			expect(processed.sort()).toEqual(["t1", "t2"]);
		} finally {
			await worker.stop();
			setLocalCaptionWorker(null);
			delete process.env.CAPTION_JOBS_DISPATCH;
		}
	});

	it("fails loudly when the worker is not running, leaving tasks for recovery", async () => {
		process.env.CAPTION_JOBS_DISPATCH = "local";
		const rpc = jest.fn(async () => ({ data: [], error: null }));
		try {
			await expect(dispatchCaptionJobs("job-1", { rpc } as never)).rejects.toThrow(/not running/);
			expect(rpc).not.toHaveBeenCalled();
		} finally {
			delete process.env.CAPTION_JOBS_DISPATCH;
		}
	});
});
