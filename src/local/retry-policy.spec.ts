import { describe, expect, it } from "@jest/globals";
import {
	MAX_LOCAL_RETRY_AFTER_MS,
	databaseBackoffMs,
	localRetryDecision,
	retryAfterMs,
} from "./retry-policy";

const decide = (overrides: Partial<Parameters<typeof localRetryDecision>[0]> = {}) =>
	localRetryDecision({
		retryable: true,
		attempt: 1,
		maxAttempts: 2,
		retryAfter: null,
		...overrides,
	});

describe("local retry policy", () => {
	it("matches the database backoff schedule", () => {
		expect([1, 2, 3, 4, 5, 6].map(databaseBackoffMs)).toEqual([
			15e3, 30e3, 60e3, 120e3, 240e3, 300e3,
		]);
	});

	it("retries a transient failure once, then stops", () => {
		expect(decide({ attempt: 1 })).toEqual({ retry: true, waitMs: 0 });
		expect(decide({ attempt: 2 })).toEqual({ retry: false, reason: "attempts-used" });
		expect(decide({ attempt: 2, maxAttempts: 3 })).toEqual({ retry: true, waitMs: 0 });
	});

	it("never retries a permanent failure", () => {
		expect(decide({ retryable: false })).toEqual({ retry: false, reason: "permanent" });
	});

	it("waits out a Retry-After longer than the database backoff, while holding the lease", () => {
		expect(decide({ retryAfter: 37_000 })).toEqual({ retry: true, waitMs: 22_000 });
		expect(decide({ retryAfter: 10_000 })).toEqual({ retry: true, waitMs: 0 });
	});

	it("does not retry when the provider asks to wait more than a minute", () => {
		expect(decide({ retryAfter: MAX_LOCAL_RETRY_AFTER_MS + 1 })).toEqual({
			retry: false,
			reason: "provider-asked-to-wait-too-long",
		});
	});

	it("reads Retry-After in seconds, milliseconds, or as a date, from wrapped errors too", () => {
		const now = Date.parse("2026-11-29T12:00:00Z");
		expect(retryAfterMs({ responseHeaders: { "Retry-After": "20" } })).toBe(20_000);
		expect(retryAfterMs({ responseHeaders: { "retry-after-ms": "1500" } })).toBe(1500);
		expect(
			retryAfterMs({ responseHeaders: { "retry-after": "Sun, 29 Nov 2026 12:00:30 GMT" } }, now),
		).toBe(30_000);
		const wrapped = {
			name: "RetryError",
			lastError: { cause: { responseHeaders: { "retry-after": "5" } } },
		};
		expect(retryAfterMs(wrapped)).toBe(5000);
		expect(retryAfterMs({ errors: [{}, { responseHeaders: { "retry-after": "3" } }] })).toBe(3000);
	});

	it("reads Gemini's RetryInfo delay from the response body", () => {
		const body = JSON.stringify({ error: { code: 429, details: [{ retryDelay: "37s" }] } });
		expect(retryAfterMs({ statusCode: 429, responseBody: body })).toBe(37_000);
	});

	it("returns null when the provider gave no guidance", () => {
		expect(retryAfterMs(new Error("Service Unavailable"))).toBeNull();
		expect(retryAfterMs({ responseHeaders: { "retry-after": "soon" } })).toBeNull();
		expect(retryAfterMs(null)).toBeNull();
	});
});
