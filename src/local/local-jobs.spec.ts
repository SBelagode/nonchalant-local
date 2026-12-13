import { describe, expect, it, jest } from "@jest/globals";

jest.mock("@aws-sdk/client-sqs", () => ({
	SQSClient: jest.fn(() => { throw new Error("SQS must not be used locally"); }),
	SendMessageBatchCommand: jest.fn(),
}));
import { dispatchCaptionJobs } from "../utils/caption-job-dispatch";
import { LocalCaptionWorker, setLocalCaptionWorker } from "./caption-worker";
import { isLocalJobRequest, processLocalCaptionTask, reserveLocalCaptionTasks } from "./local-jobs";

type Row = Record<string, unknown>;
const localUrl = "http://127.0.0.1:4020/local-images/content/abc";

// The restored database's historical jobs alongside one job created by the local API.
function database() {
	const tables: Record<string, Row[]> = {
		caption_generation_jobs: [
			{ id: "historical-job", request: { imageId: "old-image", topics: [] } },
			{ id: "local-job", request: { imageId: "new-image", topics: [], contextSnapshots: { "new-image": null } } },
		],
		caption_generation_tasks: [
			{ id: "historical-task", job_id: "historical-job", image_id: "old-image", status: "queued" },
			{ id: "local-task", job_id: "local-job", image_id: "new-image", status: "queued" },
		],
		images: [
			{ id: "old-image", url: "https://images.almostcrackd.ai/x.jpg" },
			{ id: "new-image", url: localUrl },
		],
	};
	const reserved: unknown[] = [];
	const from = (table: string) => {
		const filters: ((row: Row) => boolean)[] = [];
		const rows = () => tables[table].filter((row) => filters.every((test) => test(row)));
		const builder: Record<string, unknown> = {
			select: () => builder,
			eq: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; },
			in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; },
			limit: () => builder,
			maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
			then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve),
		};
		return builder;
	};
	const rpc = jest.fn(async (_name: string, args: { p_job_id: string | null }) => {
		reserved.push(args.p_job_id);
		if (args.p_job_id === null) throw new Error("a table-wide reservation would touch historical tasks");
		return { data: tables.caption_generation_tasks.filter((task) => task.job_id === args.p_job_id)
			.map((task) => ({ task_id: task.id })), error: null };
	});
	return { db: { from, rpc } as never, rpc, reserved, tables };
}
const storage = { keyFromReference: (url: string) => (url === localUrl ? "content/abc" : null) };

describe("local worker and historical jobs", () => {
	it("recognizes only jobs created by the local API", () => {
		expect(isLocalJobRequest({ contextSnapshots: { a: "x" } })).toBe(true);
		expect(isLocalJobRequest({ contextSnapshots: {} })).toBe(true);
		for (const request of [{ imageId: "x" }, null, { contextSnapshots: null }, { contextSnapshots: [] }]) {
			expect(isLocalJobRequest(request)).toBe(false);
		}
	});

	it("recovery reserves tasks for local jobs only, never table-wide", async () => {
		const { db, reserved } = database();
		const log = jest.fn();
		expect(await reserveLocalCaptionTasks(db, log)).toEqual(["local-task"]);
		expect(reserved).toEqual(["local-job"]);
		expect(log).toHaveBeenCalledWith("Local worker ignored pending jobs it did not create", { jobs: 1 });
	});

	it("never claims a historical task, even when one is handed to the worker", async () => {
		const { db } = database();
		const process = jest.fn(async () => {});
		await processLocalCaptionTask("historical-task", process, db, { storage });
		await processLocalCaptionTask("missing-task", process, db, { storage });
		expect(process).not.toHaveBeenCalled();
		await processLocalCaptionTask("local-task", process, db, { storage });
		expect(process).toHaveBeenCalledWith("local-task");
	});

	it("never claims a local job's task whose image is outside local storage", async () => {
		const { db, tables } = database();
		tables.images[1].url = "https://images.almostcrackd.ai/y.jpg";
		const process = jest.fn(async () => {});
		await processLocalCaptionTask("local-task", process, db, { storage });
		expect(process).not.toHaveBeenCalled();
	});

	it("dispatch after a submission or step ignores job IDs that are not local", async () => {
		process.env.CAPTION_JOBS_DISPATCH = "local";
		const { db, reserved } = database();
		const processed: string[] = [];
		const worker = new LocalCaptionWorker({ processTask: async (id) => { processed.push(id); },
			reserve: async () => [], concurrency: 1 });
		try {
			setLocalCaptionWorker(worker);
			worker.start();
			await dispatchCaptionJobs("historical-job", db);
			await dispatchCaptionJobs("local-job", db);
			await dispatchCaptionJobs(undefined, db);
			await worker.idle();
			expect(reserved).toEqual(["local-job", "local-job"]);
			// The fake reservation does not record dispatched_at, so the task may come back twice;
			// the database's reservation window and claim lease handle that for real.
			expect([...new Set(processed)]).toEqual(["local-task"]);
		} finally {
			await worker.stop();
			setLocalCaptionWorker(null);
			delete process.env.CAPTION_JOBS_DISPATCH;
		}
	});
});
