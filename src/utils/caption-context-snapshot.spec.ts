// Contextual regeneration: each job snapshots images.additional_context at submission, one job
// per owner and image may be active, and idempotent retries return the original job.
import { beforeEach, describe, expect, it, jest } from "@jest/globals";

const mockDispatch = jest.fn<(...args: unknown[]) => Promise<void>>();
let mockLocal = false;
let mockPaid = true;
jest.mock("./caption-job-dispatch", () => ({
	tryDispatchCaptionJobs: (...args: unknown[]) => mockDispatch(...args),
}));
jest.mock("./caption-job-snapshot", () => ({
	snapshotFlavorSteps: async () => [{ step: { id: 10 } }],
}));
jest.mock("./get-humor-flavor-id-from-slug", () => ({
	getHumorFlavorIdFromSlugForContext: async () => 7,
}));
jest.mock("../local/config", () => ({
	isLocalMode: () => mockLocal,
	localConfig: () => ({ allowPaidLlmCalls: mockPaid }),
}));
jest.mock("../local/storage", () => ({
	localImageStorage: () => ({
		keyFromReference: (url: string) =>
			url.startsWith("http://127.0.0.1:4020/local-images/") ? "content/x" : null,
	}),
}));

import { normalizeGenerateCaptionsForImageSetBody } from "./caption-image-set";
import { submitCaptionJob } from "./caption-jobs";

const imageId = "00000000-0000-4000-8000-000000000001";
const userId = "00000000-0000-4000-8000-0000000000aa";
type Row = Record<string, unknown>;

// A small in-memory PostgREST stand-in that really applies eq/in filters.
function createStore() {
	const tables: Record<string, Row[]> = {
		images: [{ id: imageId, url: "http://127.0.0.1:4020/local-images/content/x",
			additional_context: "  Exam week  " }],
		humor_flavor_mix: [{ humor_flavor_id: 7, caption_count: 1 }],
		caption_generation_jobs: [],
		caption_generation_tasks: [],
	};
	const from = (table: string) => {
		const filters: ((row: Row) => boolean)[] = [];
		let max = Infinity;
		const rows = () => (tables[table] ?? []).filter((row) => filters.every((test) => test(row)))
			.slice(0, max);
		const builder: Record<string, unknown> = {
			select: () => builder,
			eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
			in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
			limit: (count: number) => { max = count; return builder; },
			maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
			then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve),
		};
		return builder;
	};
	let nextJob = 0;
	const rpc = jest.fn(async (_name: string, args: Record<string, unknown>) => {
		const id = `00000000-0000-4000-8000-00000000010${nextJob++}`;
		tables.caption_generation_jobs.push({ id, user_id: args.p_user_id, client_id: args.p_client_id,
			idempotency_key: args.p_idempotency_key, request: args.p_request });
		for (const task of args.p_tasks as Row[]) {
			tables.caption_generation_tasks.push({ job_id: id, image_id: task.imageId, status: "queued" });
		}
		return { data: id, error: null };
	});
	const context = { type: "user", userId, supabase: { from } } as never;
	return { tables, db: { from, rpc } as never, rpc, context };
}

const body = (value: Record<string, unknown>) => normalizeGenerateCaptionsForImageSetBody(value);

describe("context snapshot in the request body", () => {
	it("keeps the request unchanged when no context is sent", () => {
		expect(body({ imageId })).toEqual({ imageId, topics: [] });
	});

	it("normalizes context the way the app does", () => {
		expect(body({ imageId, additionalContext: "  Exam week  " }).additionalContext).toBe("Exam week");
		expect(body({ imageId, additionalContext: "   " }).additionalContext).toBeNull();
		expect(body({ imageId, additionalContext: null }).additionalContext).toBeNull();
		expect(body({ imageId, additionalContext: "x".repeat(280) }).additionalContext).toHaveLength(280);
	});

	it("rejects invalid context", () => {
		for (const additionalContext of ["x".repeat(281), "Use ${step1Output}", 42, {}]) {
			expect(() => body({ imageId, additionalContext })).toThrow();
		}
		expect(() => body({ studyImageSetId: 3, additionalContext: "x" })).toThrow(/requires imageId/);
	});
});

describe("submitting a job with a context snapshot", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		mockLocal = false;
		mockPaid = true;
		mockDispatch.mockResolvedValue(undefined);
	});

	it("stores the saved context in the job, so later edits cannot reach it", async () => {
		const store = createStore();
		await submitCaptionJob(store.context, body({ imageId }), "key-1", store.db);
		const [, args] = store.rpc.mock.calls[0];
		expect(args.p_request).toEqual({ imageId, topics: [], contextSnapshots: { [imageId]: "Exam week" } });
	});

	it("snapshots a cleared context as null", async () => {
		const store = createStore();
		store.tables.images[0].additional_context = null;
		await submitCaptionJob(store.context, body({ imageId, additionalContext: null }), "key-1", store.db);
		expect(store.rpc.mock.calls[0][1].p_request).toMatchObject({ contextSnapshots: { [imageId]: null } });
	});

	it("refuses a snapshot that differs from the saved context (save first, then submit)", async () => {
		const store = createStore();
		await expect(submitCaptionJob(store.context, body({ imageId, additionalContext: "Never saved" }),
			"key-1", store.db)).rejects.toMatchObject({ statusCode: 409, data: { code: "context_mismatch" } });
		expect(store.rpc).not.toHaveBeenCalled();
	});

	it("accepts a snapshot that matches the saved context", async () => {
		const store = createStore();
		await expect(submitCaptionJob(store.context, body({ imageId, additionalContext: "Exam week" }),
			"key-1", store.db)).resolves.toMatchObject({ jobId: expect.any(String) });
	});

	it("refuses a second job while one is active for the same image", async () => {
		const store = createStore();
		await submitCaptionJob(store.context, body({ imageId }), "key-1", store.db);
		await expect(submitCaptionJob(store.context, body({ imageId }), "key-2", store.db))
			.rejects.toMatchObject({ statusCode: 409, data: { code: "generation_in_progress" } });
		store.tables.caption_generation_tasks[0].status = "completed";
		await expect(submitCaptionJob(store.context, body({ imageId }), "key-3", store.db)).resolves.toBeTruthy();
	});

	it("does not count another user's active job on the same image", async () => {
		const store = createStore();
		store.tables.caption_generation_jobs.push({ id: "other-job", user_id: "someone-else", request: {} });
		store.tables.caption_generation_tasks.push({ job_id: "other-job", image_id: imageId, status: "running" });
		await expect(submitCaptionJob(store.context, body({ imageId }), "key-1", store.db)).resolves.toBeTruthy();
	});

	it("starts exactly one job for simultaneous submissions", async () => {
		const store = createStore();
		const results = await Promise.allSettled([1, 2, 3, 4].map((n) =>
			submitCaptionJob(store.context, body({ imageId }), `key-${n}`, store.db)));
		expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
		expect(store.rpc).toHaveBeenCalledTimes(1);
	});

	it("returns the same job for simultaneous retries of one request", async () => {
		const store = createStore();
		const results = await Promise.all([1, 2, 3].map(() =>
			submitCaptionJob(store.context, body({ imageId, additionalContext: "Exam week" }), "same", store.db)));
		expect(new Set(results.map((result) => result.jobId)).size).toBe(1);
		expect(store.rpc).toHaveBeenCalledTimes(1);
	});

	it("returns the original job for a retry even after the context changed", async () => {
		const store = createStore();
		const first = await submitCaptionJob(store.context, body({ imageId }), "key-1", store.db);
		store.tables.images[0].additional_context = "Edited later";
		const retry = await submitCaptionJob(store.context, body({ imageId }), "key-1", store.db);
		expect(retry.jobId).toBe(first.jobId);
		expect(store.tables.caption_generation_jobs[0].request).toMatchObject({
			contextSnapshots: { [imageId]: "Exam week" },
		});
	});

	it("refuses a key reused with a different context", async () => {
		const store = createStore();
		await submitCaptionJob(store.context, body({ imageId, additionalContext: "Exam week" }), "key-1", store.db);
		await expect(submitCaptionJob(store.context, body({ imageId, additionalContext: null }), "key-1",
			store.db)).rejects.toMatchObject({ statusCode: 409, data: { code: "idempotency_conflict" } });
	});

	it("in local mode, refuses images outside local storage and refuses while paid calls are off", async () => {
		mockLocal = true;
		const store = createStore();
		store.tables.images[0].url = "https://images.almostcrackd.ai/x.jpg";
		await expect(submitCaptionJob(store.context, body({ imageId }), "key-1", store.db))
			.rejects.toMatchObject({ statusCode: 403, data: { code: "image_not_local" } });
		mockPaid = false;
		await expect(submitCaptionJob(store.context, body({ imageId }), "key-1", store.db))
			.rejects.toMatchObject({ statusCode: 503, data: { code: "paid_calls_disabled" } });
		expect(store.rpc).not.toHaveBeenCalled();
	});
});
