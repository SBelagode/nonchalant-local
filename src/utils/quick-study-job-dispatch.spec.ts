import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { QuickStudyJobDb } from "../types/quick-study-jobs";
const mockSend = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockDestroy = jest.fn();
const mockRpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("@aws-sdk/client-sqs", () => ({
	SQSClient: jest.fn().mockImplementation(() => ({ send: mockSend, destroy: mockDestroy })),
	SendMessageBatchCommand: jest.fn().mockImplementation((input) => input),
}));
import { dispatchQuickStudyJobs, tryDispatchQuickStudyJobs } from "./quick-study-job-dispatch";
describe("Quick Study dispatch recovery", () => {
	const db = { rpc: mockRpc } as unknown as QuickStudyJobDb;
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.QUICK_STUDY_JOBS_QUEUE_URL = "https://sqs.example.test/quick";
		mockRpc.mockResolvedValue({
			data: Array.from({ length: 23 }, (_, i) => ({ task_id: `task-${i}` })),
			error: null,
		});
		mockSend.mockResolvedValue({ Successful: [] });
	});
	it("reserves tasks and sends only IDs in SQS batches of ten", async () => {
		await dispatchQuickStudyJobs("job", db);
		expect(mockRpc).toHaveBeenCalledWith("dispatch_quick_study_import_tasks", { p_job_id: "job" });
		const commands = mockSend.mock.calls.map(
			([command]) => command as { Entries: { MessageBody: string }[] },
		);
		expect(commands.map((c) => c.Entries.length)).toEqual([10, 10, 3]);
		expect(JSON.parse(commands[0].Entries[0].MessageBody)).toEqual({ taskId: "task-0" });
		expect(mockDestroy).toHaveBeenCalled();
	});
	it("detects a partially failed SQS batch", async () => {
		mockSend.mockResolvedValueOnce({ Failed: [{ Id: "task-0" }] });
		await expect(dispatchQuickStudyJobs("job", db)).rejects.toThrow("dispatch failed");
		expect(mockDestroy).toHaveBeenCalled();
	});
	it("keeps committed jobs accepted when immediate dispatch fails", async () => {
		mockSend.mockRejectedValue(new Error("SQS unavailable"));
		await expect(tryDispatchQuickStudyJobs("job", db)).resolves.toBeUndefined();
		expect(mockDestroy).toHaveBeenCalled();
	});
	it("does not send when the reservation fails", async () => {
		mockRpc.mockResolvedValueOnce({ error: new Error("DB unavailable") });
		await expect(dispatchQuickStudyJobs("job", db)).rejects.toThrow("DB unavailable");
		expect(mockSend).not.toHaveBeenCalled();
	});
});
