// LOCAL DEVELOPMENT ONLY. A shorter retry policy for the local worker, decided entirely in this
// process. The SQL task functions are unchanged: fail_caption_generation_task still records the
// failure and its backoff (15 s, 30 s, 60 s, ...) and claim_caption_generation_task still owns
// leases and its own five-attempt limit. Locally, a step is retried at most
// LOCAL_TRANSIENT_RETRY_ATTEMPTS times in total, so a busy provider costs about half a minute
// instead of five.
//
// A provider's Retry-After is respected: if it asks for longer than the database backoff, the
// worker keeps the lease and waits out the difference before recording the failure, so the next
// attempt cannot start early. A provider asking for more than a minute (for example an exhausted
// quota) is not retried locally.
export const MAX_LOCAL_RETRY_AFTER_MS = 60_000;

// The delay fail_caption_generation_task applies after the given attempt (1-based).
export const databaseBackoffMs = (attempt: number) =>
	Math.min(300, Math.round(15 * 2 ** (Math.max(1, attempt) - 1))) * 1000;

type ErrorLike = {
	responseHeaders?: Record<string, string | undefined>;
	responseBody?: unknown;
	lastError?: unknown;
	cause?: unknown;
	errors?: unknown[];
};

function headerValue(headers: ErrorLike["responseHeaders"], name: string) {
	if (!headers) return undefined;
	const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
	return key ? headers[key] : undefined;
}

function fromError(error: ErrorLike, now: number): number | null {
	const ms = Number(headerValue(error.responseHeaders, "retry-after-ms"));
	if (Number.isFinite(ms) && ms >= 0) return ms;
	const after = headerValue(error.responseHeaders, "retry-after")?.trim();
	if (after) {
		if (/^\d+(\.\d+)?$/.test(after)) return Number(after) * 1000;
		const date = Date.parse(after);
		if (Number.isFinite(date)) return Math.max(0, date - now);
	}
	// Gemini returns its advice in the body as RetryInfo, e.g. "retryDelay": "37s".
	if (typeof error.responseBody === "string") {
		const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(error.responseBody);
		if (match) return Number(match[1]) * 1000;
	}
	return null;
}

// The provider's requested wait, from the error or any error it wraps; null when it gave none.
export function retryAfterMs(error: unknown, now = Date.now()): number | null {
	const queue: unknown[] = [error];
	for (let seen = 0; queue.length && seen < 10; seen++) {
		const current = queue.shift() as ErrorLike | null;
		if (!current || typeof current !== "object") continue;
		const found = fromError(current, now);
		if (found !== null) return found;
		queue.push(current.lastError, current.cause, ...(current.errors ?? []));
	}
	return null;
}

export type LocalRetryDecision =
	| { retry: true; waitMs: number }
	| { retry: false; reason: "permanent" | "attempts-used" | "provider-asked-to-wait-too-long" };

export function localRetryDecision({
	retryable,
	attempt,
	maxAttempts,
	retryAfter,
}: {
	retryable: boolean;
	attempt: number;
	maxAttempts: number;
	retryAfter: number | null;
}): LocalRetryDecision {
	if (!retryable) return { retry: false, reason: "permanent" };
	if (attempt >= maxAttempts) return { retry: false, reason: "attempts-used" };
	if (retryAfter !== null && retryAfter > MAX_LOCAL_RETRY_AFTER_MS) {
		return { retry: false, reason: "provider-asked-to-wait-too-long" };
	}
	return { retry: true, waitMs: Math.max(0, (retryAfter ?? 0) - databaseBackoffMs(attempt)) };
}
