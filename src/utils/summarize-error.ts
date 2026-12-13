// Log-safe summary of an error. Provider errors from the AI SDK carry the full request body
// (rendered prompt and image bytes), so they must never be logged whole in local development.
type ErrorShape = {
	statusCode?: number;
	status?: number;
	name?: string;
	code?: string;
	isRetryable?: boolean;
	message?: string;
	url?: string;
	lastError?: unknown;
	cause?: unknown;
};

// The AI SDK wraps provider failures (RetryError.lastError, NoObjectGeneratedError.cause).
export function innermostHttpError(error: unknown): ErrorShape | null {
	let current = error as ErrorShape | null;
	for (let depth = 0; current && depth < 5; depth++) {
		if (current.statusCode !== undefined || current.status !== undefined) return current;
		const next = (current.lastError ?? current.cause) as ErrorShape | undefined;
		if (!next || next === current) break;
		current = next;
	}
	return error as ErrorShape | null;
}

export function summarizeError(error: unknown) {
	const inner = innermostHttpError(error);
	let host: string | undefined;
	try {
		host = inner?.url ? new URL(inner.url).host : undefined;
	} catch {}
	return {
		name: (error as ErrorShape | null)?.name ?? "Error",
		status: inner?.statusCode ?? inner?.status,
		code: inner?.code,
		retryable: inner?.isRetryable,
		host,
		message: String(inner?.message ?? "").replace(/\s+/g, " ").slice(0, 300),
	};
}
