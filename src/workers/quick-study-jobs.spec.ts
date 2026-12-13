import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { QuickStudyJobDb } from "../types/quick-study-jobs";
const mockRpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockUpload = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockStore = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockInsert = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../utils/quick-study-job-db", () => ({
	createQuickStudyJobDb: () => ({ rpc: mockRpc }),
}));
jest.mock("../utils/upload-image-from-url", () => ({
	uploadImageFromUrlForContext: (...args: unknown[]) => mockUpload(...args),
	storeImageFromUrlForContext: (...args: unknown[]) => mockStore(...args),
}));
jest.mock("../utils/insert-image", () => ({
	insertImageForContext: (...args: unknown[]) => mockInsert(...args),
}));
import {
	classifyQuickStudyError,
	handler,
	isQuickStudyHostedUrl,
	processQuickStudyTask,
} from "./quick-study-jobs";

describe("Quick Study import worker", () => {
	const hosted = "https://images.almostcrackd.ai/actor/target.jpg";
	let images: Map<string, { id: string; url: string; profile_id: string }>;
	const db = {
		rpc: mockRpc,
		from: () => ({
			select: () => ({
				eq: (_key: string, id: string) => ({
					maybeSingle: async () => ({ data: images.get(id) ?? null, error: null }),
				}),
			}),
		}),
	} as unknown as QuickStudyJobDb;
	const claim = () => ({
		job: { id: "job", user_id: "actor" },
		task: {
			id: "task",
			target_image_id: "target",
			source_image_id: null as string | null,
			source_url: "https://external.example/image.jpg",
			lease_token: "lease",
		},
	});
	const immediateClaim = () => ({
		...claim(),
		job: {
			id: "job",
			user_id: "actor",
			save_mode: "immediate",
			image_host: "images.almostcrackd.ai",
		},
	});
	let savedDomain: string | undefined;
	beforeEach(() => {
		jest.resetAllMocks();
		savedDomain = process.env.BASE_DOMAIN;
		process.env.BASE_DOMAIN = "almostcrackd.ai";
		images = new Map();
		mockRpc.mockResolvedValue({ data: true, error: null });
		mockStore.mockResolvedValue({ imageId: "target", key: "actor/target.jpg" });
		mockUpload.mockImplementation(async () => {
			images.set("target", { id: "target", url: hosted, profile_id: "actor" });
			return {};
		});
		mockInsert.mockImplementation(async () => {
			images.set("target", { id: "target", url: hosted, profile_id: "actor" });
			return {};
		});
	});
	afterEach(() => {
		// biome-ignore lint/performance/noDelete: Node turns undefined environment assignments into the string "undefined".
		if (savedDomain === undefined) delete process.env.BASE_DOMAIN;
		else process.env.BASE_DOMAIN = savedDomain;
	});
	it("uploads outside an HTTP request with stable IDs and the actor but no JWT", async () => {
		mockRpc.mockResolvedValueOnce({ data: claim(), error: null });
		await processQuickStudyTask("task", db);
		expect(mockUpload).toHaveBeenCalledWith(
			{ type: "user", userId: "actor", supabase: db },
			{ imageUrl: "https://external.example/image.jpg", isCommonUse: false },
			{ imageId: "target", abortSignal: expect.any(AbortSignal) },
		);
		expect(mockRpc).toHaveBeenCalledWith("finish_quick_study_import_task", {
			p_task_id: "task",
			p_lease_token: "lease",
			p_image_id: "target",
			p_image_host: "images.almostcrackd.ai",
		});
	});
	it("reuses an upload saved before a lost completion response", async () => {
		images.set("target", { id: "target", url: hosted, profile_id: "actor" });
		mockRpc.mockResolvedValueOnce({ data: claim(), error: null });
		await processQuickStudyTask("task", db);
		expect(mockUpload).not.toHaveBeenCalled();
		expect(mockInsert).not.toHaveBeenCalled();
		expect(mockRpc).toHaveBeenCalledWith(
			"finish_quick_study_import_task",
			expect.objectContaining({ p_image_id: "target" }),
		);
	});
	it("copies a production image referenced by ID into staging", async () => {
		const input = claim();
		input.task.source_image_id = "source";
		input.task.source_url = "https://images.crackd.ai/source.jpg";
		images.set("source", { id: "source", url: input.task.source_url, profile_id: "other" });
		mockRpc.mockResolvedValueOnce({ data: input, error: null });
		await processQuickStudyTask("task", db);
		expect(mockUpload).toHaveBeenCalledWith(
			expect.anything(),
			{ imageUrl: input.task.source_url, isCommonUse: false },
			expect.objectContaining({ imageId: "target" }),
		);
	});
	it("reuses an authorized image already in the current environment", async () => {
		const input = claim();
		input.task.source_image_id = "source";
		images.set("source", { id: "source", url: hosted, profile_id: "other" });
		mockRpc.mockResolvedValueOnce({ data: input, error: null });
		await processQuickStudyTask("task", db);
		expect(mockUpload).not.toHaveBeenCalled();
		expect(mockRpc).toHaveBeenCalledWith(
			"finish_quick_study_import_task",
			expect.objectContaining({ p_image_id: "source" }),
		);
	});
	it("saves a pasted current-environment URL privately without downloading it", async () => {
		const input = claim();
		input.task.source_url = hosted;
		mockRpc.mockResolvedValueOnce({ data: input, error: null });
		await processQuickStudyTask("task", db);
		expect(mockInsert).toHaveBeenCalledWith(
			expect.objectContaining({ userId: "actor" }),
			"target",
			"actor/target.jpg",
			false,
		);
		expect(mockUpload).not.toHaveBeenCalled();
	});
	it("does nothing on a duplicate delivery without an available lease", async () => {
		mockRpc.mockResolvedValueOnce({ data: null, error: null });
		await processQuickStudyTask("task", db);
		expect(mockUpload).not.toHaveBeenCalled();
		expect(mockRpc).toHaveBeenCalledTimes(1);
	});
	it("lets the database discard a stale completion without another write", async () => {
		mockRpc
			.mockResolvedValueOnce({ data: claim(), error: null })
			.mockResolvedValueOnce({ data: false, error: null });
		await processQuickStudyTask("task", db);
		expect(mockRpc).toHaveBeenCalledTimes(2);
	});
	it("durably records transient errors without exposing signed URLs or caption content", async () => {
		mockRpc.mockResolvedValueOnce({ data: claim(), error: null });
		mockUpload.mockRejectedValueOnce({ statusCode: 503, message: "secret source URL" });
		await processQuickStudyTask("task", db);
		expect(mockRpc).toHaveBeenCalledWith("fail_quick_study_import_task", {
			p_task_id: "task",
			p_lease_token: "lease",
			p_error: "Image preparation failed (HTTP 503)",
			p_retryable: true,
		});
	});
	it("asks SQS to retry when failure cannot be recorded in the database", async () => {
		mockRpc
			.mockResolvedValueOnce({ data: claim(), error: null })
			.mockResolvedValueOnce({ error: new Error("Database down") });
		mockUpload.mockRejectedValueOnce(new Error("Download failed"));
		await expect(processQuickStudyTask("task", db)).rejects.toThrow("Database down");
	});
	it.each([408, 429, 500, 504])("retries HTTP %s", (statusCode) => {
		expect(classifyQuickStudyError({ statusCode }).retryable).toBe(true);
	});
	it.each([400, 401, 403, 404])("does not retry permanent HTTP %s", (statusCode) => {
		expect(classifyQuickStudyError({ statusCode }).retryable).toBe(false);
	});
	it("classifies deadlines and constraint errors", () => {
		expect(classifyQuickStudyError({ name: "TimeoutError" })).toEqual({
			retryable: true,
			message: "Image preparation timed out",
		});
		expect(classifyQuickStudyError({ code: "23503" }).retryable).toBe(false);
	});
	it.each([
		"https://images.crackd.ai/a.jpg",
		"http://images.almostcrackd.ai/a.jpg",
		"https://images.almostcrackd.ai.evil.test/a.jpg",
		"https://user@images.almostcrackd.ai/a.jpg",
	])("requires the exact canonical environment: %s", (url) => {
		expect(isQuickStudyHostedUrl(url, "images.almostcrackd.ai")).toBe(false);
	});
	it("reports malformed messages as individual SQS failures", async () => {
		await expect(handler({ Records: [{ messageId: "bad", body: "not JSON" }] })).resolves.toEqual({
			batchItemFailures: [{ itemIdentifier: "bad" }],
		});
	});
	it("replaces a saved external image using the API storage pipeline without inserting captions or images", async () => {
		const input = immediateClaim();
		images.set("target", { id: "target", url: input.task.source_url, profile_id: "actor" });
		mockRpc.mockResolvedValueOnce({ data: input, error: null });
		await processQuickStudyTask("task", db);
		expect(mockStore).toHaveBeenCalledWith(
			{ type: "user", userId: "actor", supabase: db },
			{ imageUrl: input.task.source_url },
			{ imageId: "target", abortSignal: expect.any(AbortSignal) },
		);
		expect(mockRpc).toHaveBeenCalledWith("finish_external_image_replacement", {
			p_task_id: "task",
			p_lease_token: "lease",
			p_image_url: hosted,
			p_image_host: "images.almostcrackd.ai",
		});
		expect(mockUpload).not.toHaveBeenCalled();
		expect(mockInsert).not.toHaveBeenCalled();
	});
	it.each([
		null,
		"https://images.almostcrackd.ai/changed.jpg",
		"https://external.example/changed.jpg",
	])("lets the transaction resolve a deleted or changed image: %s", async (url) => {
		if (url) images.set("target", { id: "target", url, profile_id: "actor" });
		mockRpc.mockResolvedValueOnce({ data: immediateClaim(), error: null });
		await processQuickStudyTask("task", db);
		expect(mockStore).not.toHaveBeenCalled();
		expect(mockRpc).toHaveBeenCalledWith(
			"finish_external_image_replacement",
			expect.objectContaining({ p_image_url: null }),
		);
	});
	it("records replacement failures for retry without removing saved records", async () => {
		const input = immediateClaim();
		images.set("target", { id: "target", url: input.task.source_url, profile_id: "actor" });
		mockRpc.mockResolvedValueOnce({ data: input, error: null });
		mockStore.mockRejectedValueOnce({ statusCode: 504 });
		await processQuickStudyTask("task", db);
		expect(images.get("target")?.url).toBe(input.task.source_url);
		expect(mockRpc).toHaveBeenCalledWith(
			"fail_quick_study_import_task",
			expect.objectContaining({ p_retryable: true }),
		);
	});
	it("refuses to run a replacement in the other environment", async () => {
		const input = immediateClaim();
		input.job.image_host = "images.crackd.ai";
		mockRpc.mockResolvedValueOnce({ data: input, error: null });
		await processQuickStudyTask("task", db);
		expect(mockStore).not.toHaveBeenCalled();
		expect(mockRpc).toHaveBeenCalledWith(
			"fail_quick_study_import_task",
			expect.objectContaining({ p_retryable: false }),
		);
	});
});
