import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CaptionJobDb } from "./caption-job-db";
import type { RequestDbContext } from "./request-db-context";

const mockDispatch = jest.fn<(...args: unknown[]) => Promise<void>>();
const mockSnapshot = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockImages = jest.fn<(...args: unknown[]) => Promise<string[]>>();
const mockFlavor = jest.fn<(...args: unknown[]) => Promise<number>>();
jest.mock("./caption-job-dispatch", () => ({
	tryDispatchCaptionJobs: (...args: unknown[]) => mockDispatch(...args),
}));
jest.mock("./caption-job-snapshot", () => ({
	snapshotFlavorSteps: (...args: unknown[]) => mockSnapshot(...args),
}));
jest.mock("./caption-image-set", () => ({
	getStudyImageSetImageIdsForContext: (...args: unknown[]) => mockImages(...args),
}));
jest.mock("./get-humor-flavor-id-from-slug", () => ({
	getHumorFlavorIdFromSlugForContext: (...args: unknown[]) => mockFlavor(...args),
}));

import {
	getCaptionJob,
	normalizeIdempotencyKey,
	submitCaptionJob,
	summarizeCaptionJob,
	type CaptionTaskProgress,
} from "./caption-jobs";

describe("caption job API service", () => {
	const imageId = "00000000-0000-4000-8000-000000000001";
	const jobId = "00000000-0000-4000-8000-000000000002";
	const rpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
	let context: RequestDbContext;
	let db: CaptionJobDb;
	let query: { select: jest.Mock; eq: jest.Mock; maybeSingle: jest.Mock<() => Promise<unknown>> };
	let rows: Record<string, unknown[]>;
	beforeEach(() => {
		jest.clearAllMocks();
		query = { select: jest.fn(), eq: jest.fn(), maybeSingle: jest.fn<() => Promise<unknown>>() };
		query.select.mockReturnValue(query);
		query.eq.mockReturnValue(query);
		// The active-job lookup (no task is queued or running in these tests).
		Object.assign(query, {
			in: jest.fn().mockReturnValue(query),
			limit: jest.fn().mockReturnValue(query),
			then: (resolve: (value: unknown) => unknown) =>
				Promise.resolve({ data: [], error: null }).then(resolve),
		});
		query.maybeSingle.mockResolvedValue({ data: null, error: null });
		db = { from: () => query, rpc } as unknown as CaptionJobDb;
		rows = {
			images: [{ id: imageId }],
			humor_flavor_mix: [{ humor_flavor_id: 7, caption_count: 2 }],
		};
		context = {
			type: "machine",
			clientId: "client-1",
			token: "must-not-be-stored",
			authClientRowId: 1,
			scopes: ["captions:write"],
			supabase: {
				from: (table: string) => ({
					select: () => ({
						in: async () => ({ data: rows[table], error: null }),
						then: (resolve: (value: unknown) => unknown) =>
							Promise.resolve({ data: rows[table], error: null }).then(resolve),
					}),
				}),
			},
		} as unknown as RequestDbContext;
		rpc.mockResolvedValue({ data: jobId, error: null });
		mockSnapshot.mockResolvedValue([{ step: { id: 10 } }]);
		mockImages.mockResolvedValue([imageId]);
		mockFlavor.mockResolvedValue(7);
		mockDispatch.mockResolvedValue(undefined);
	});
	it("submits the existing body as durable tasks, captures prompts, and omits credentials", async () => {
		const input = { imageId, topics: ["campus"] };
		await expect(submitCaptionJob(context, input, "request-1", db)).resolves.toEqual({
			jobId,
			statusUrl: `/pipeline/caption-job/${jobId}`,
		});
		expect(rpc).toHaveBeenCalledWith("submit_caption_generation_job", {
			p_user_id: null,
			p_client_id: "client-1",
			p_idempotency_key: "request-1",
			// The saved context is snapshotted into the job (no context saved here).
			p_request: { ...input, contextSnapshots: { [imageId]: null } },
			p_tasks: [{ imageId, humorFlavorId: 7, captionCount: 2, steps: [{ step: { id: 10 } }] }],
		});
		expect(JSON.stringify(rpc.mock.calls)).not.toContain("must-not-be-stored");
		expect(mockDispatch).toHaveBeenCalledWith(jobId, db);
	});
	it("returns the existing job before resolving mutable image sets or flavors", async () => {
		query.maybeSingle.mockResolvedValue({
			data: { id: jobId, request: { topics: [], studyImageSetId: 3 } },
			error: null,
		});
		await expect(
			submitCaptionJob(context, { studyImageSetId: 3, topics: [] }, "same-key", db),
		).resolves.toMatchObject({ jobId });
		expect(query.eq).toHaveBeenCalledWith("client_id", "client-1");
		expect(mockImages).not.toHaveBeenCalled();
		expect(mockSnapshot).not.toHaveBeenCalled();
		expect(rpc).not.toHaveBeenCalled();
	});
	it("rejects reusing a key with changed topics", async () => {
		query.maybeSingle.mockResolvedValue({
			data: { id: jobId, request: { imageId, topics: ["old"] } },
			error: null,
		});
		await expect(
			submitCaptionJob(context, { imageId, topics: ["new"] }, "same-key", db),
		).rejects.toMatchObject({ statusCode: 409 });
	});
	it("validates image visibility before using the privileged job RPC", async () => {
		rows.images = [];
		await expect(submitCaptionJob(context, { imageId }, undefined, db)).rejects.toMatchObject({
			statusCode: 404,
		});
		expect(rpc).not.toHaveBeenCalled();
	});
	it("rejects an empty flavor mix instead of accepting a job that cannot run", async () => {
		rows.humor_flavor_mix = [];
		await expect(submitCaptionJob(context, { imageId }, undefined, db)).rejects.toMatchObject({
			statusCode: 400,
		});
	});
	it("enforces ownership in the status lookup", async () => {
		rpc.mockResolvedValueOnce({ data: null, error: null });
		await expect(
			getCaptionJob({ type: "user", userId: "other-user", token: "jwt" }, jobId, db),
		).rejects.toMatchObject({ statusCode: 404 });
		expect(rpc).toHaveBeenCalledWith("get_caption_generation_job", {
			p_job_id: jobId,
			p_user_id: "other-user",
			p_client_id: null,
		});
	});
	it("rejects malformed keys and status IDs", async () => {
		expect(() => normalizeIdempotencyKey(" ")).toThrow();
		expect(() => normalizeIdempotencyKey("x".repeat(201))).toThrow();
		await expect(
			getCaptionJob({ type: "user", userId: "user", token: "jwt" }, "invalid", db),
		).rejects.toMatchObject({ statusCode: 400 });
	});
});

describe("caption job progress", () => {
	const task = (
		status: CaptionTaskProgress["status"],
		completedSteps = 0,
	): CaptionTaskProgress => ({
		taskId: "task",
		imageId: "image",
		humorFlavorId: 7,
		status,
		completedSteps,
		totalSteps: 3,
		attempts: 0,
		captionIds: status === "completed" ? ["caption"] : [],
		error: status === "failed" ? "failed step" : null,
		updatedAt: "now",
	});
	it("distinguishes queued work, active work, completed work, and partial failure", () => {
		expect(summarizeCaptionJob([task("queued")]).status).toBe("queued");
		expect(summarizeCaptionJob([task("queued", 1)]).status).toBe("running");
		expect(summarizeCaptionJob([task("running")]).status).toBe("running");
		expect(summarizeCaptionJob([task("failed")]).status).toBe("failed");
		expect(summarizeCaptionJob([task("completed", 3)]).status).toBe("completed");
		expect(summarizeCaptionJob([task("completed", 3), task("failed", 1)])).toMatchObject({
			status: "partially_completed",
			captionIds: ["caption"],
			progress: { total: 2, completed: 1, failed: 1, completedSteps: 4, totalSteps: 6 },
			errors: [{ step: 2, message: "failed step" }],
		});
	});
});
