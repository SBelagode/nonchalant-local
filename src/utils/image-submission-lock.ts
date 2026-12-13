// Serializes job submission per owner and image inside this process, so "is a job already
// active?" and "insert the job" cannot interleave between two requests. This is atomic only
// for a single API process, which is how the local server runs. A multi-instance deployment
// needs the database-level guard proposed in proposed-migrations/ (option 3b).
const tails = new Map<string, Promise<void>>();

export async function withImageSubmissionLocks<T>(keys: string[], run: () => Promise<T>): Promise<T> {
	// A fixed order prevents two multi-image submissions from waiting on each other.
	const ordered = [...new Set(keys)].sort();
	const releases: (() => void)[] = [];
	try {
		for (const key of ordered) {
			const previous = tails.get(key) ?? Promise.resolve();
			let release!: () => void;
			const current = new Promise<void>((resolve) => {
				release = resolve;
			});
			const tail = previous.then(() => current);
			tails.set(key, tail);
			releases.push(() => {
				release();
				if (tails.get(key) === tail) tails.delete(key);
			});
			await previous;
		}
		return await run();
	} finally {
		for (const release of releases.reverse()) release();
	}
}
