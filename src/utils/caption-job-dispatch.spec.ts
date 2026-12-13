import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import type { CaptionJobDb } from "./caption-job-db";

const mockSend = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockDestroy = jest.fn();
const mockRpc = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("@aws-sdk/client-sqs", () => ({
	SQSClient: jest.fn().mockImplementation(() => ({ send: mockSend, destroy: mockDestroy })),
	SendMessageBatchCommand: jest.fn().mockImplementation((input) => input),
}));
import { dispatchCaptionJobs, tryDispatchCaptionJobs } from "./caption-job-dispatch";

describe("caption job dispatch", () => {
	const db = { rpc: mockRpc } as unknown as CaptionJobDb;
	beforeEach(() => {
		jest.clearAllMocks();
		process.env.CAPTION_JOBS_QUEUE_URL = "https://sqs.example.test/jobs";
		mockRpc.mockResolvedValue({ data: [{ task_id: "task-1" }], error: null });
		mockSend.mockResolvedValue({ Successful: [{ Id: "task-1" }] });
	});
	it("sends only task IDs in batches of at most ten after reserving database work", async () => {
		mockRpc.mockResolvedValue({
			data: Array.from({ length: 23 }, (_, index) => ({ task_id: `task-${index}` })),
			error: null,
		});
		await dispatchCaptionJobs("job-1", db);
		expect(mockRpc).toHaveBeenCalledWith("dispatch_caption_generation_tasks", {
			p_job_id: "job-1",
		});
		expect(mockSend).toHaveBeenCalledTimes(3);
		const commands = mockSend.mock.calls.map(
			([command]) => command as { Entries: { MessageBody: string }[] },
		);
		expect(commands.map((command) => command.Entries.length)).toEqual([10, 10, 3]);
		expect(JSON.parse(commands[0].Entries[0].MessageBody)).toEqual({ taskId: "task-0" });
		expect(mockDestroy).toHaveBeenCalled();
	});
	it("treats a partial SQS batch failure as a dispatch failure", async () => {
		mockSend.mockResolvedValueOnce({ Failed: [{ Id: "task-1", Code: "InternalError" }] });
		await expect(dispatchCaptionJobs("job-1", db)).rejects.toThrow(
			"Failed to dispatch 1 caption tasks",
		);
	});
	it("keeps an accepted job recoverable when immediate queue delivery fails", async () => {
		mockSend.mockRejectedValueOnce(new Error("SQS unavailable"));
		await expect(tryDispatchCaptionJobs("job-1", db)).resolves.toBeUndefined();
		expect(mockDestroy).toHaveBeenCalled();
	});
	it("does not send messages when the database reservation fails", async () => {
		mockRpc.mockResolvedValueOnce({ error: new Error("Database down") });
		await expect(dispatchCaptionJobs("job-1", db)).rejects.toThrow("Database down");
		expect(mockSend).not.toHaveBeenCalled();
	});
});
