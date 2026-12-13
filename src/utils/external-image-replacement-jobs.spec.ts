import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { QuickStudyJobDb } from "../types/quick-study-jobs";
import type { UserRequestDbContext } from "./request-db-context";
const mockDispatch = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock("./quick-study-job-dispatch", () => ({
	tryDispatchQuickStudyJobs: (...args: unknown[]) => mockDispatch(...args),
}));
import {
	acknowledgeExternalImageReplacementFailures,
	externalImageJobFilters,
	listExternalImageReplacementJobs,
	retryExternalImageReplacementJob,
} from "./external-image-replacement-jobs";

describe("external image replacement observability", () => {
	const taskId = "00000000-0000-4000-8000-000000000001";
	const context = {
		type: "user",
		userId: "actor",
		token: "never-store-this-jwt",
	} as UserRequestDbContext;
	const rpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
	const db = { rpc } as unknown as QuickStudyJobDb;
	beforeEach(() => {
		jest.resetAllMocks();
		rpc.mockResolvedValue({ data: {}, error: null });
	});
	it("passes bounded filters and the verified actor without persisting the JWT", async () => {
		await listExternalImageReplacementJobs(
			context,
			externalImageJobFilters.parse({ mine: "true", status: "failed", offset: "25" }),
			db,
		);
		expect(rpc).toHaveBeenCalledWith("list_external_image_replacement_jobs", {
			p_user_id: "actor",
			p_status: "failed",
			p_offset: 25,
			p_limit: 25,
			p_mine: true,
		});
		expect(JSON.stringify(rpc.mock.calls)).not.toContain(context.token);
	});
	it.each([{ status: "bogus" }, { offset: -1 }, { limit: 101 }, { mine: "yes" }])(
		"rejects invalid filters %j",
		(input) => {
			expect(externalImageJobFilters.safeParse(input).success).toBe(false);
		},
	);
	it("requeues only the owning actor's failed task and dispatches its import", async () => {
		rpc.mockResolvedValue({
			data: { jobId: taskId, importId: "import", queued: true },
			error: null,
		});
		await retryExternalImageReplacementJob(context, taskId, db);
		expect(rpc).toHaveBeenCalledWith("retry_external_image_replacement_job", {
			p_task_id: taskId,
			p_user_id: "actor",
		});
		expect(mockDispatch).toHaveBeenCalledWith("import", db);
	});
	it("does not dispatch a job that another request already retried", async () => {
		rpc.mockResolvedValue({
			data: { jobId: taskId, importId: "import", queued: false },
			error: null,
		});
		await retryExternalImageReplacementJob(context, taskId, db);
		expect(mockDispatch).not.toHaveBeenCalled();
	});
	it("hides missing or unowned jobs and rejects unsafe IDs", async () => {
		rpc.mockResolvedValue({ data: null, error: null });
		await expect(retryExternalImageReplacementJob(context, taskId, db)).rejects.toMatchObject({
			statusCode: 404,
		});
		await expect(retryExternalImageReplacementJob(context, "../unsafe", db)).rejects.toMatchObject({
			statusCode: 400,
		});
		expect(mockDispatch).not.toHaveBeenCalled();
	});
	it("dismisses only failures in the actor's observed snapshot", async () => {
		const before = "2026-10-08T18:00:00Z";
		rpc.mockResolvedValue({ data: 3, error: null });
		expect(await acknowledgeExternalImageReplacementFailures(context, before, db)).toEqual({
			acknowledged: 3,
		});
		expect(rpc).toHaveBeenCalledWith("acknowledge_external_image_replacement_failures", {
			p_user_id: "actor",
			p_before: before,
		});
	});
	it.each(["invalid", "2100-01-01T00:00:00Z"])(
		"rejects invalid acknowledgement cutoff %s",
		async (before) => {
			await expect(
				acknowledgeExternalImageReplacementFailures(context, before, db),
			).rejects.toMatchObject({ statusCode: 400 });
			expect(rpc).not.toHaveBeenCalled();
		},
	);
});
