// The local worker's shorter timeout and retry budget. Database task state is still recorded only
// through the existing claim, checkpoint and fail functions (mocked here as RPCs).
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CaptionJobDb } from "../utils/caption-job-db";

const mockStep = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
let mockLocal = true;
jest.mock("../utils/make-pipeline-step-request", () => ({
	makePipelineStepRequestForContext: (...args: unknown[]) => mockStep(...args),
}));
jest.mock("../utils/caption-job-dispatch", () => ({
	tryDispatchCaptionJobs: async () => undefined,
}));
jest.mock("../utils/caption-job-db", () => ({ createCaptionJobDb: () => ({ rpc: mockRpc }) }));
jest.mock("../utils/generate-captions", () => ({ prepareGeneratedCaptions: () => ["final joke"] }));
jest.mock("../local/config", () => ({
	isLocalMode: () => mockLocal,
	localConfig: () => ({ modelTimeoutSeconds: 90, transientRetryAttempts: 2 }),
}));

import { processCaptionTask } from "./caption-jobs";

const db = { rpc: mockRpc } as unknown as CaptionJobDb;
const claim = (attempts: number, outputs: string[] = []) => ({
	data: {
		job: {
			id: "job-1",
			user_id: "user-1",
			client_id: null,
			request: { contextSnapshots: { "image-1": "Exam week" } },
		},
		task: {
			id: "task-1",
			image_id: "image-1",
			humor_flavor_id: 99,
			caption_request_id: 3,
			llm_prompt_chain_id: 4,
			caption_count: 1,
			lease_token: "lease-1",
			attempts,
			steps: [{ step: { id: 154 } }, { step: { id: 155 } }, { step: { id: 156 } }],
			outputs,
		},
	},
	error: null,
});
const providerError = (statusCode: number, extra: Record<string, unknown> = {}) =>
	Object.assign(new Error("provider error"), { statusCode, ...extra });
const failCall = () =>
	mockRpc.mock.calls.find(([name]) => name === "fail_caption_generation_task")?.[1] as
		| { p_retryable: boolean; p_error: string }
		| undefined;

describe("local caption worker retry policy", () => {
	beforeEach(() => {
		jest.resetAllMocks();
		mockLocal = true;
		mockRpc.mockResolvedValue({ data: true, error: null });
	});
	afterEach(() => jest.useRealTimers());

	it("gives each model call 90 seconds and marks only the last step as final", async () => {
		const timeout = jest.spyOn(AbortSignal, "timeout");
		mockStep.mockResolvedValue({ result: "output" });
		mockRpc.mockResolvedValueOnce(claim(1));
		await processCaptionTask("task-1", db);
		mockRpc.mockResolvedValueOnce(claim(1, ["a", "b"]));
		await processCaptionTask("task-1", db);
		expect(timeout).toHaveBeenCalledWith(90_000);
		expect((mockStep.mock.calls[0][8] as { finalStep: boolean }).finalStep).toBe(false);
		expect((mockStep.mock.calls[1][8] as { finalStep: boolean }).finalStep).toBe(true);
		expect((mockStep.mock.calls[0][8] as { stepIndex: number }).stepIndex).toBe(0);
		expect((mockStep.mock.calls[1][8] as { stepIndex: number }).stepIndex).toBe(2);
		expect((mockStep.mock.calls[1][8] as { additionalContext: string }).additionalContext).toBe(
			"Exam week",
		);
		timeout.mockRestore();
	});

	it.each([429, 503])("a %i on the first attempt is retried", async (status) => {
		mockStep.mockRejectedValue(providerError(status));
		mockRpc.mockResolvedValueOnce(claim(1));
		await processCaptionTask("task-1", db);
		expect(failCall()).toEqual(expect.objectContaining({ p_retryable: true }));
		expect(failCall()?.p_error).toBe(`Generation step failed (upstream status ${status})`);
	});

	it.each([429, 503])(
		"a %i on the second attempt fails the task instead of backing off again",
		async (status) => {
			mockStep.mockRejectedValue(providerError(status));
			mockRpc.mockResolvedValueOnce(claim(2));
			await processCaptionTask("task-1", db);
			expect(failCall()).toEqual(expect.objectContaining({ p_retryable: false }));
		},
	);

	it("a timed-out call counts as one attempt and is retried once", async () => {
		mockStep.mockRejectedValue(Object.assign(new Error("aborted"), { name: "TimeoutError" }));
		mockRpc.mockResolvedValueOnce(claim(1));
		await processCaptionTask("task-1", db);
		expect(failCall()).toEqual({
			p_task_id: "task-1",
			p_lease_token: "lease-1",
			p_error: "Generation step timed out",
			p_retryable: true,
		});
		expect(mockRpc).not.toHaveBeenCalledWith(
			"checkpoint_caption_generation_task",
			expect.anything(),
		);
	});

	it("never retries permanent provider failures", async () => {
		mockStep.mockRejectedValue(providerError(404, { isRetryable: false }));
		mockRpc.mockResolvedValueOnce(claim(1));
		await processCaptionTask("task-1", db);
		expect(failCall()).toEqual(expect.objectContaining({ p_retryable: false }));
	});

	it("waits out Retry-After before recording the failure, so the retry cannot start early", async () => {
		jest.useFakeTimers();
		mockStep.mockRejectedValue(providerError(429, { responseHeaders: { "retry-after": "37" } }));
		mockRpc.mockResolvedValueOnce(claim(1));
		const run = processCaptionTask("task-1", db);
		await jest.advanceTimersByTimeAsync(21_000);
		expect(failCall()).toBeUndefined();
		await jest.advanceTimersByTimeAsync(1_000);
		await run;
		expect(failCall()).toEqual(expect.objectContaining({ p_retryable: true }));
	});

	it("does not retry when the provider asks for a long wait", async () => {
		mockStep.mockRejectedValue(providerError(429, { responseHeaders: { "retry-after": "3600" } }));
		mockRpc.mockResolvedValueOnce(claim(1));
		await processCaptionTask("task-1", db);
		expect(failCall()).toEqual(expect.objectContaining({ p_retryable: false }));
	});

	it("a retried step resumes from the saved outputs and commits once", async () => {
		mockStep.mockResolvedValue({ result: "final" });
		mockRpc.mockResolvedValueOnce(claim(2, ["a", "b"]));
		await processCaptionTask("task-1", db);
		expect(mockStep).toHaveBeenCalledTimes(1);
		expect(mockStep.mock.calls[0][6]).toEqual(["a", "b"]);
		const checkpoints = mockRpc.mock.calls.filter(
			([name]) => name === "checkpoint_caption_generation_task",
		);
		expect(checkpoints).toHaveLength(1);
		expect(checkpoints[0][1]).toEqual(
			expect.objectContaining({ p_lease_token: "lease-1", p_captions: ["final joke"] }),
		);
	});

	it("outside local mode, the hosted policy is unchanged", async () => {
		mockLocal = false;
		const timeout = jest.spyOn(AbortSignal, "timeout");
		mockStep.mockRejectedValue(providerError(503));
		mockRpc.mockResolvedValueOnce(claim(4));
		await processCaptionTask("task-1", db);
		expect(timeout).toHaveBeenCalledWith(10 * 60 * 1000);
		expect(failCall()).toEqual(expect.objectContaining({ p_retryable: true }));
		timeout.mockRestore();
	});
});
