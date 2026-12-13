import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { LocalCaptionWorker, localCaptionWorker, setLocalCaptionWorker } from "./caption-worker";
import { withImageSubmissionLocks } from "../utils/image-submission-lock";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => { resolve = done; });
	return { promise, resolve };
}

describe("local caption worker", () => {
	let worker: LocalCaptionWorker | null = null;
	afterEach(async () => {
		await worker?.stop();
		worker = null;
		setLocalCaptionWorker(null);
	});

	it("reserves pending work on start and processes it", async () => {
		const processed: string[] = [];
		worker = new LocalCaptionWorker({
			processTask: async (id) => { processed.push(id); },
			reserve: async () => ["a", "b"],
			concurrency: 2,
		});
		worker.start();
		await tick();
		await worker.idle();
		expect(processed).toEqual(["a", "b"]);
	});

	it("never runs more tasks at once than its concurrency", async () => {
		let running = 0;
		let peak = 0;
		const gates = new Map<string, ReturnType<typeof deferred>>();
		worker = new LocalCaptionWorker({
			processTask: async (id) => {
				running += 1;
				peak = Math.max(peak, running);
				const gate = deferred();
				gates.set(id, gate);
				await gate.promise;
				running -= 1;
			},
			reserve: async () => [],
			concurrency: 2,
		});
		worker.start();
		worker.enqueue(["1", "2", "3", "4", "5"]);
		for (let round = 0; round < 5; round++) {
			await tick();
			for (const gate of gates.values()) gate.resolve();
		}
		await worker.idle();
		expect(peak).toBe(2);
		expect(gates.size).toBe(5);
	});

	it("does not queue the same task twice", async () => {
		const processed: string[] = [];
		const gate = deferred();
		worker = new LocalCaptionWorker({
			processTask: async (id) => { processed.push(id); await gate.promise; },
			reserve: async () => [],
			concurrency: 1,
		});
		worker.start();
		worker.enqueue(["busy", "next", "next", "next"]);
		gate.resolve();
		await worker.idle();
		expect(processed).toEqual(["busy", "next"]);
	});

	it("runs a task again when its next step is dispatched while the last one finishes", async () => {
		const processed: string[] = [];
		worker = new LocalCaptionWorker({
			processTask: async (id) => {
				processed.push(id);
				// processCaptionTask dispatches the next step before it returns.
				if (processed.length === 1) worker?.enqueue([id]);
			},
			reserve: async () => [],
			concurrency: 1,
		});
		worker.start();
		worker.enqueue(["multi-step"]);
		await tick();
		await worker.idle();
		expect(processed).toEqual(["multi-step", "multi-step"]);
	});

	it("keeps going after a task error and logs only an error code", async () => {
		const log = jest.fn();
		const processed: string[] = [];
		worker = new LocalCaptionWorker({
			processTask: async (id) => {
				processed.push(id);
				if (id === "bad") throw Object.assign(new Error("prompt text and sk-secret"), { code: "PGRST301" });
			},
			reserve: async () => [],
			concurrency: 1,
			log,
		});
		worker.start();
		worker.enqueue(["bad", "good"]);
		await tick();
		await worker.idle();
		expect(processed).toEqual(["bad", "good"]);
		expect(log).toHaveBeenCalledWith("Local caption task failed", { taskId: "bad", error: "PGRST301" });
		expect(JSON.stringify(log.mock.calls)).not.toContain("sk-secret");
	});

	it("recovers on a timer, the way the scheduled dispatcher did", async () => {
		jest.useFakeTimers();
		try {
			const reserve = jest.fn(async () => [] as string[]);
			worker = new LocalCaptionWorker({ processTask: async () => {}, reserve, concurrency: 1,
				recoveryIntervalMs: 1000 });
			worker.start();
			expect(reserve).toHaveBeenCalledTimes(1);
			jest.advanceTimersByTime(3000);
			expect(reserve).toHaveBeenCalledTimes(4);
			await worker.stop();
			jest.advanceTimersByTime(3000);
			expect(reserve).toHaveBeenCalledTimes(4);
		} finally {
			jest.useRealTimers();
		}
	});

	it("survives a failed recovery pass", async () => {
		const log = jest.fn();
		worker = new LocalCaptionWorker({ processTask: async () => {},
			reserve: async () => { throw Object.assign(new Error("db"), { code: "57014" }); },
			concurrency: 1, log });
		worker.start();
		await tick();
		expect(log).toHaveBeenCalledWith("Local caption recovery failed", { error: "57014" });
	});

	it("ignores work after it stops", async () => {
		const processTask = jest.fn(async () => {});
		worker = new LocalCaptionWorker({ processTask, reserve: async () => [], concurrency: 1 });
		worker.enqueue(["before-start"]);
		worker.start();
		await worker.stop();
		worker.enqueue(["after-stop"]);
		await tick();
		expect(processTask).not.toHaveBeenCalled();
		expect(worker.active).toBe(false);
	});

	it("is registered for the dispatcher", () => {
		const instance = new LocalCaptionWorker({ processTask: async () => {}, reserve: async () => [],
			concurrency: 1 });
		setLocalCaptionWorker(instance);
		expect(localCaptionWorker()).toBe(instance);
	});
});

describe("image submission lock", () => {
	it("serializes submissions for the same image and runs different images in parallel", async () => {
		const order: string[] = [];
		const gate = deferred();
		const first = withImageSubmissionLocks(["user:a:img1"], async () => {
			order.push("first-start");
			await gate.promise;
			order.push("first-end");
		});
		const second = withImageSubmissionLocks(["user:a:img1"], async () => { order.push("second"); });
		const other = withImageSubmissionLocks(["user:a:img2"], async () => { order.push("other"); });
		await tick();
		expect(order).toEqual(["first-start", "other"]);
		gate.resolve();
		await Promise.all([first, second, other]);
		expect(order).toEqual(["first-start", "other", "first-end", "second"]);
	});

	it("releases the lock when the submission fails", async () => {
		await expect(withImageSubmissionLocks(["k"], async () => { throw new Error("boom"); }))
			.rejects.toThrow("boom");
		await expect(withImageSubmissionLocks(["k"], async () => "ok")).resolves.toBe("ok");
	});

	it("does not deadlock when two submissions lock overlapping images in different orders", async () => {
		const results = await Promise.all([
			withImageSubmissionLocks(["x", "y"], async () => { await tick(); return 1; }),
			withImageSubmissionLocks(["y", "x"], async () => 2),
		]);
		expect(results).toEqual([1, 2]);
	});
});
