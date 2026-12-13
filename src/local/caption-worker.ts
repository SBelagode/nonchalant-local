// LOCAL DEVELOPMENT ONLY. Replaces AWS SQS and the Lambda consumers with an in-process queue.
//
// The database stays the source of truth, exactly as in the hosted design: tasks are reserved
// by dispatch_caption_generation_tasks, claimed with a lease by claim_caption_generation_task,
// checkpointed step by step, and retried with backoff by fail_caption_generation_task. The
// queue only carries wake-ups. A periodic recovery pass stands in for the scheduled
// dispatcher, so tasks waiting on backoff, expired leases and lost wake-ups all resume.
export type LocalWorkerOptions = {
	processTask: (taskId: string) => Promise<void>;
	reserve: () => Promise<string[]>;
	concurrency: number;
	recoveryIntervalMs?: number;
	log?: (message: string, detail?: Record<string, unknown>) => void;
};

export class LocalCaptionWorker {
	private queued: string[] = [];
	private waiting = new Set<string>();
	private inFlight = new Set<string>();
	// A wake-up for a task that is still finishing its previous step runs right after it.
	private rerun = new Set<string>();
	private running = 0;
	private timer: NodeJS.Timeout | null = null;
	private stopped = true;
	private idleWaiters: (() => void)[] = [];

	constructor(private options: LocalWorkerOptions) {}

	get active() {
		return !this.stopped;
	}

	start() {
		if (!this.stopped) return;
		this.stopped = false;
		const interval = this.options.recoveryIntervalMs ?? 15_000;
		this.timer = setInterval(() => void this.recover(), interval);
		this.timer.unref?.();
		void this.recover();
	}

	async stop() {
		this.stopped = true;
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		this.queued = [];
		this.waiting.clear();
		this.rerun.clear();
		await this.idle();
	}

	// A queued task is not added twice. Duplicate wake-ups that do slip through are harmless:
	// claiming returns nothing while another worker holds the lease.
	enqueue(taskIds: string[]) {
		if (this.stopped) return;
		for (const taskId of taskIds) {
			if (this.inFlight.has(taskId)) this.rerun.add(taskId);
			else if (!this.waiting.has(taskId)) {
				this.waiting.add(taskId);
				this.queued.push(taskId);
			}
		}
		this.pump();
	}

	async recover() {
		if (this.stopped) return;
		try {
			this.enqueue(await this.options.reserve());
		} catch (error) {
			this.options.log?.("Local caption recovery failed", { error: errorCode(error) });
		}
	}

	idle() {
		if (this.running === 0 && this.queued.length === 0) return Promise.resolve();
		return new Promise<void>((resolve) => this.idleWaiters.push(resolve));
	}

	private pump() {
		while (!this.stopped && this.running < this.options.concurrency && this.queued.length) {
			const taskId = this.queued.shift() as string;
			this.waiting.delete(taskId);
			this.inFlight.add(taskId);
			this.running += 1;
			void this.options
				.processTask(taskId)
				.catch((error) => {
					// processCaptionTask records step failures itself; this is a claim or database
					// error. The task stays durable and the recovery pass retries it.
					this.options.log?.("Local caption task failed", { taskId, error: errorCode(error) });
				})
				.finally(() => {
					this.running -= 1;
					this.inFlight.delete(taskId);
					if (this.rerun.delete(taskId)) this.enqueue([taskId]);
					this.pump();
					if (this.running === 0 && this.queued.length === 0) {
						for (const resolve of this.idleWaiters.splice(0)) resolve();
					}
				});
		}
	}
}

// Provider and database errors can quote prompts or keys, so only a code or name is logged.
function errorCode(error: unknown) {
	const candidate = error as { code?: string; statusCode?: number; name?: string } | null;
	return candidate?.code ?? candidate?.statusCode ?? candidate?.name ?? "unknown";
}

let worker: LocalCaptionWorker | null = null;
export function setLocalCaptionWorker(value: LocalCaptionWorker | null) {
	worker = value;
}
export function localCaptionWorker() {
	return worker;
}
