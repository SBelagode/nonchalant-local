import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { QuickStudyInputRow, QuickStudyJobDb } from "../types/quick-study-jobs";
import type { UserRequestDbContext } from "./request-db-context";
const mockDispatch = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.mock("./quick-study-job-dispatch", () => ({
	tryDispatchQuickStudyJobs: (...args: unknown[]) => mockDispatch(...args),
}));
import {
	getQuickStudyJob,
	quickStudyRequestSchema,
	requireQuickStudyAdmin,
	retryQuickStudyJob,
	submitQuickStudyJob,
} from "./quick-study-jobs";

describe("Quick Study job submission", () => {
	const jobId = "00000000-0000-4000-8000-000000000001";
	const imageId = "00000000-0000-4000-8000-000000000002";
	const rpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
	const lookupImages = jest.fn<(...args: unknown[]) => Promise<unknown>>();
	const admin = jest.fn<(...args: unknown[]) => Promise<unknown>>();
	const db = { rpc } as unknown as QuickStudyJobDb;
	const context = {
		type: "user",
		userId: jobId,
		token: "user-jwt-not-for-storage",
		supabase: {
			from: () => ({
				select: () => ({
					in: lookupImages,
					eq: () => ({ single: admin }),
				}),
			}),
		},
	} as unknown as UserRequestDbContext;
	const row = (overrides: Partial<QuickStudyInputRow> = {}): QuickStudyInputRow => ({
		key: "a",
		imageId: null,
		imageUrl: "https://external.example/a.jpg",
		caption: "one",
		flavorId: null,
		userId: null,
		meta: null,
		...overrides,
	});
	const saved = {
		jobId,
		savedImmediately: true,
		status: "completed",
		rows: [
			{
				captionId: "saved-caption",
				imageId,
				previewUrl: "https://external.example/a.jpg",
				status: "complete",
			},
		],
	};
	let savedDomain: string | undefined;
	beforeEach(() => {
		jest.resetAllMocks();
		savedDomain = process.env.BASE_DOMAIN;
		process.env.BASE_DOMAIN = "almostcrackd.ai";
		rpc.mockResolvedValue({ data: saved, error: null });
		rpc.mockResolvedValueOnce({ data: null, error: null });
		lookupImages.mockResolvedValue({ data: [{ id: imageId, url: row().imageUrl }], error: null });
		admin.mockResolvedValue({ data: { is_superadmin: true }, error: null });
	});
	afterEach(() => {
		// biome-ignore lint/performance/noDelete: Node stringifies undefined assignments.
		if (savedDomain === undefined) delete process.env.BASE_DOMAIN;
		else process.env.BASE_DOMAIN = savedDomain;
	});
	it("groups duplicate URLs into one durable upload task and preserves input order", async () => {
		await submitQuickStudyJob(
			context,
			{ jobId, rows: [row(), row({ key: "b", caption: "two" })] },
			db,
		);
		const args = rpc.mock.calls[1][1] as { p_tasks: { rows: { ordinal: number }[] }[] };
		expect(args.p_tasks).toHaveLength(1);
		expect(args.p_tasks[0].rows.map((r) => r.ordinal)).toEqual([0, 1]);
		expect(JSON.stringify(rpc.mock.calls)).not.toContain("user-jwt-not-for-storage");
		expect(mockDispatch).toHaveBeenCalledWith(jobId, db);
	});
	it("uses the authorized database URL for an image ID and groups it with the same pasted URL", async () => {
		await submitQuickStudyJob(
			context,
			{
				jobId,
				rows: [row(), row({ key: "b", imageId, imageUrl: "https://client.example/untrusted.jpg" })],
			},
			db,
		);
		expect(lookupImages).toHaveBeenCalledWith("id", [imageId]);
		expect(rpc).toHaveBeenCalledWith(
			"save_quick_study_import",
			expect.objectContaining({
				p_tasks: [expect.objectContaining({ sourceUrl: row().imageUrl, sourceImageId: imageId })],
			}),
		);
	});
	it("never uses an inaccessible image ID with worker credentials", async () => {
		lookupImages.mockResolvedValue({ data: [], error: null });
		await expect(
			submitQuickStudyJob(context, { jobId, rows: [row({ imageId })] }, db),
		).rejects.toMatchObject({ statusCode: 404 });
		expect(rpc.mock.calls.map((call) => call[0])).not.toContain("save_quick_study_import");
	});
	it("recovers accepted inputs without resolving image IDs again after a lost response", async () => {
		rpc
			.mockReset()
			.mockResolvedValueOnce({ data: { jobId }, error: null })
			.mockResolvedValue({ data: saved, error: null });
		await submitQuickStudyJob(context, { jobId, rows: [row({ imageId })] }, db);
		expect(lookupImages).not.toHaveBeenCalled();
		expect(rpc).toHaveBeenCalledWith(
			"save_quick_study_import",
			expect.objectContaining({ p_tasks: [] }),
		);
	});
	it.each(["almostcrackd.ai", "crackd.ai"])(
		"returns permanent caption IDs before upload and binds the job to %s",
		async (domain) => {
			process.env.BASE_DOMAIN = domain;
			expect(await submitQuickStudyJob(context, { jobId, rows: [row()] }, db)).toEqual(saved);
			expect(rpc).toHaveBeenCalledWith(
				"save_quick_study_import",
				expect.objectContaining({
					p_user_id: context.userId,
					p_image_host: `images.${domain}`,
				}),
			);
		},
	);
	it("returns a conflict if the existing ID is reused with changed inputs", async () => {
		rpc
			.mockReset()
			.mockResolvedValueOnce({ data: { jobId }, error: null })
			.mockResolvedValueOnce({
				error: { message: "Import ID already used with different inputs" },
			});
		await expect(submitQuickStudyJob(context, { jobId, rows: [row()] }, db)).rejects.toMatchObject({
			statusCode: 409,
		});
		expect(mockDispatch).not.toHaveBeenCalled();
	});
	it("enforces ownership on status and retry requests", async () => {
		await expect(getQuickStudyJob(context, jobId, db)).rejects.toMatchObject({ statusCode: 404 });
		rpc.mockResolvedValueOnce({ data: null, error: null });
		await expect(retryQuickStudyJob(context, jobId, db)).rejects.toMatchObject({ statusCode: 404 });
		expect(rpc).not.toHaveBeenCalledWith("retry_quick_study_import_job", expect.anything());
	});
	it("requires superadmin permissions via the requesting user's client", async () => {
		await requireQuickStudyAdmin(context);
		admin.mockResolvedValue({ data: { is_superadmin: false }, error: null });
		await expect(requireQuickStudyAdmin(context)).rejects.toMatchObject({ statusCode: 403 });
	});
	it("validates keys, HTTP URLs and caption content and retains unknown author metadata", () => {
		expect(quickStudyRequestSchema.safeParse({ jobId, rows: [row(), row()] }).success).toBe(false);
		expect(
			quickStudyRequestSchema.safeParse({ jobId, rows: [row({ imageUrl: "file:///a.jpg" })] })
				.success,
		).toBe(false);
		expect(
			quickStudyRequestSchema.safeParse({ jobId, rows: [row({ caption: " " })] }).success,
		).toBe(false);
		const input = quickStudyRequestSchema.parse({
			jobId,
			rows: [row({ userId: "old-author", meta: { user_id: "old-author" } })],
		});
		expect(input.rows[0].userId).toBeNull();
		expect(input.rows[0].meta).toEqual({ user_id: "old-author" });
	});
});
