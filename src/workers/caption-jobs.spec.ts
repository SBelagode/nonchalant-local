import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CaptionJobDb } from "../utils/caption-job-db";

const mockStep = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockDispatch = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockPrepare = jest.fn<(...args: unknown[]) => string[]>();
jest.mock("../utils/make-pipeline-step-request", () => ({
	makePipelineStepRequestForContext: (...args: unknown[]) => mockStep(...args),
}));
jest.mock("../utils/caption-job-dispatch", () => ({
	tryDispatchCaptionJobs: (...args: unknown[]) => mockDispatch(...args),
}));
jest.mock("../utils/caption-job-db", () => ({ createCaptionJobDb: () => ({ rpc: mockRpc }) }));
jest.mock("../utils/generate-captions", () => ({
	prepareGeneratedCaptions: (...args: unknown[]) => mockPrepare(...args),
}));

import { classifyCaptionJobError, handler, processCaptionTask } from "./caption-jobs";

describe("caption job worker", () => {
	const db = { rpc: mockRpc } as unknown as CaptionJobDb;
	const claim = () => ({
		job: { id: "job-1", user_id: "user-1", client_id: null, request: { topics: ["campus"] } },
		task: {
			id: "task-1",
			image_id: "image-1",
			humor_flavor_id: 7,
			caption_request_id: 3,
			llm_prompt_chain_id: 4,
			caption_count: null,
			lease_token: "lease-1",
			steps: [{ step: { id: 10 } }, { step: { id: 11 } }],
			outputs: [] as string[],
		},
	});
	beforeEach(() => {
		jest.resetAllMocks();
		mockRpc.mockResolvedValue({ data: true, error: null });
		mockStep.mockResolvedValue({ result: "saved result" });
		mockDispatch.mockResolvedValue(undefined);
		mockPrepare.mockReturnValue(["final joke"]);
	});
	it("runs one step, commits its output, then dispatches the continuation", async () => {
		mockRpc.mockResolvedValueOnce({ data: claim(), error: null });
		await processCaptionTask("task-1", db);
		expect(mockStep).toHaveBeenCalledTimes(1);
		expect(mockStep).toHaveBeenCalledWith(
			expect.objectContaining({ type: "user", userId: "user-1", supabase: db }),
			7,
			10,
			"image-1",
			3,
			4,
			[],
			["campus"],
			expect.objectContaining({
				snapshot: { step: { id: 10 } },
				abortSignal: expect.any(AbortSignal),
			}),
		);
		expect(mockRpc).toHaveBeenCalledWith("checkpoint_caption_generation_task", {
			p_task_id: "task-1",
			p_lease_token: "lease-1",
			p_output: "saved result",
			p_captions: null,
		});
		expect(mockDispatch).toHaveBeenCalledWith("job-1", db);
	});
	it("resumes at the next step and publishes final captions in the checkpoint transaction", async () => {
		const saved = claim();
		saved.task.outputs = ["already paid for"];
		mockRpc.mockResolvedValueOnce({ data: saved, error: null });
		await processCaptionTask("task-1", db);
		expect(mockStep.mock.calls[0][2]).toBe(11);
		expect(mockStep.mock.calls[0][6]).toEqual(["already paid for"]);
		expect(mockRpc).toHaveBeenCalledWith(
			"checkpoint_caption_generation_task",
			expect.objectContaining({ p_captions: ["final joke"] }),
		);
		expect(mockDispatch).not.toHaveBeenCalled();
	});
	it("does no generation for a duplicate delivery with no available lease", async () => {
		mockRpc.mockResolvedValueOnce({ data: null, error: null });
		await processCaptionTask("task-1", db);
		expect(mockStep).not.toHaveBeenCalled();
	});
	it("does not schedule another step if a stale lease cannot commit", async () => {
		mockRpc
			.mockResolvedValueOnce({ data: claim(), error: null })
			.mockResolvedValueOnce({ data: false, error: null });
		await processCaptionTask("task-1", db);
		expect(mockDispatch).not.toHaveBeenCalled();
	});
	it("retries rate limits without exposing provider response contents", async () => {
		mockRpc.mockResolvedValueOnce({ data: claim(), error: null });
		mockStep.mockRejectedValue({ statusCode: 429, message: "sensitive prompt" });
		await processCaptionTask("task-1", db);
		expect(mockRpc).toHaveBeenCalledWith("fail_caption_generation_task", {
			p_task_id: "task-1",
			p_lease_token: "lease-1",
			p_retryable: true,
			p_error: "Generation step failed (upstream status 429)",
		});
		expect(mockPrepare).not.toHaveBeenCalled();
	});
	it("does not retry permanent provider authentication failures", () => {
		expect(classifyCaptionJobError({ statusCode: 401 })).toMatchObject({ retryable: false });
		expect(classifyCaptionJobError({ name: "TimeoutError" })).toEqual({
			retryable: true,
			message: "Generation step timed out",
		});
	});
	it("requests SQS retry if the database cannot durably record the failure", async () => {
		mockRpc
			.mockResolvedValueOnce({ data: claim(), error: null })
			.mockResolvedValueOnce({ error: new Error("DB down") });
		mockStep.mockRejectedValue(new Error("upstream down"));
		await expect(processCaptionTask("task-1", db)).rejects.toThrow("DB down");
	});
	it("returns individual failures for malformed SQS messages", async () => {
		await expect(handler({ Records: [{ messageId: "bad", body: "not json" }] })).resolves.toEqual({
			batchItemFailures: [{ itemIdentifier: "bad" }],
		});
	});
});

describe("caption job worker context snapshots", () => {
	const db = { rpc: mockRpc } as unknown as CaptionJobDb;
	const claimWith = (request: Record<string, unknown>) => ({
		job: { id: "job-1", user_id: "user-1", client_id: null, request },
		task: { id: "task-1", image_id: "image-1", humor_flavor_id: 7, caption_request_id: 3,
			llm_prompt_chain_id: 4, caption_count: null, lease_token: "lease-1",
			steps: [{ step: { id: 10 } }, { step: { id: 11 } }], outputs: [] as string[] },
	});
	beforeEach(() => {
		jest.resetAllMocks();
		mockStep.mockResolvedValue({ result: "saved result" });
		mockDispatch.mockResolvedValue(undefined);
	});
	const optionsPassed = () => (mockStep.mock.calls[0] as unknown[])[8] as Record<string, unknown>;

	it("passes the job's own context copy for this image to the step", async () => {
		mockRpc.mockResolvedValueOnce({
			data: claimWith({ topics: [], contextSnapshots: { "image-1": "Exam week", other: "x" } }), error: null });
		mockRpc.mockResolvedValue({ data: true, error: null });
		await processCaptionTask("task-1", db);
		expect(optionsPassed().additionalContext).toBe("Exam week");
	});

	it("passes a cleared snapshot as null, not as missing", async () => {
		mockRpc.mockResolvedValueOnce({
			data: claimWith({ topics: [], contextSnapshots: { "image-1": null } }), error: null });
		mockRpc.mockResolvedValue({ data: true, error: null });
		await processCaptionTask("task-1", db);
		expect(Object.hasOwn(optionsPassed(), "additionalContext")).toBe(true);
		expect(optionsPassed().additionalContext).toBeNull();
	});

	it("leaves older jobs without a snapshot reading the image row", async () => {
		mockRpc.mockResolvedValueOnce({ data: claimWith({ topics: [] }), error: null });
		mockRpc.mockResolvedValue({ data: true, error: null });
		await processCaptionTask("task-1", db);
		expect(optionsPassed().additionalContext).toBeUndefined();
	});
});

describe("provider error classification", () => {
	it("treats a provider's permanent errors as permanent, even when wrapped", () => {
		const notFound = Object.assign(new Error("model not found"), { statusCode: 404, isRetryable: false });
		expect(classifyCaptionJobError(notFound).retryable).toBe(false);
		expect(classifyCaptionJobError({ name: "AI_RetryError", lastError: notFound }).retryable).toBe(false);
		expect(classifyCaptionJobError({ name: "AI_NoObjectGeneratedError", cause: notFound }).retryable).toBe(false);
		expect(classifyCaptionJobError(Object.assign(new Error("bad"), { statusCode: 500, isRetryable: false })).retryable)
			.toBe(false);
	});

	it("classifies the reported model-availability errors and bounds the 503 retries", async () => {
		const { assertModelAvailable, clearUnavailableModels, rememberUnavailableModel } = await import(
			"../local/model-overrides"
		);
		const { localRetryDecision } = await import("../local/retry-policy");
		// OpenAI's response for a shut-down snapshot: permanent, never retried.
		const deprecated = Object.assign(new Error("The model gpt-5-2025-08-07 has been deprecated."), {
			name: "AI_APICallError",
			statusCode: 404,
			isRetryable: false,
		});
		expect(classifyCaptionJobError(deprecated)).toEqual({
			retryable: false,
			message: "Generation step failed (upstream status 404)",
		});
		// Later steps fail fast from the unavailable-model memory, also permanently.
		clearUnavailableModels();
		rememberUnavailableModel("OpenAI", "gpt-5-2025-08-07");
		let remembered: unknown;
		try {
			assertModelAvailable("OpenAI", "gpt-5-2025-08-07");
		} catch (error) {
			remembered = error;
		}
		clearUnavailableModels();
		expect(classifyCaptionJobError(remembered).retryable).toBe(false);
		// Gemini's overload: transient, retried only within LOCAL_TRANSIENT_RETRY_ATTEMPTS.
		const highDemand = Object.assign(new Error("This model is currently experiencing high demand."), {
			name: "AI_APICallError",
			statusCode: 503,
			isRetryable: true,
		});
		const retryable = classifyCaptionJobError(highDemand).retryable;
		expect(retryable).toBe(true);
		expect(localRetryDecision({ retryable, attempt: 1, maxAttempts: 2, retryAfter: null })).toEqual({
			retry: true,
			waitMs: 0,
		});
		expect(localRetryDecision({ retryable, attempt: 2, maxAttempts: 2, retryAfter: null })).toEqual({
			retry: false,
			reason: "attempts-used",
		});
		expect(localRetryDecision({ retryable: false, attempt: 1, maxAttempts: 5, retryAfter: null })).toEqual({
			retry: false,
			reason: "permanent",
		});
	});

	it("still retries transient provider errors, including wrapped ones", () => {
		const overloaded = Object.assign(new Error("overloaded"), { statusCode: 503, isRetryable: true });
		expect(classifyCaptionJobError(overloaded).retryable).toBe(true);
		expect(classifyCaptionJobError({ name: "AI_RetryError", lastError: overloaded }).retryable).toBe(true);
		expect(classifyCaptionJobError(Object.assign(new Error("slow"), { statusCode: 429 })).retryable).toBe(true);
		expect(classifyCaptionJobError(new Error("network")).retryable).toBe(true);
	});
});
