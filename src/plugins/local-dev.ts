// LOCAL DEVELOPMENT ONLY. Validates the configuration, confirms the approved Supabase project,
// and starts the in-process caption worker. Any failure stops the server.
import { processCaptionTask } from "~/workers/caption-jobs";
import { LocalCaptionWorker, setLocalCaptionWorker } from "~/local/caption-worker";
import { LocalConfigError, loadLocalConfig, markLocalReady, verifyLocalProject } from "~/local/config";
import { createCaptionJobDb } from "~/utils/caption-job-db";
import { processLocalCaptionTask, reserveLocalCaptionTasks } from "~/local/local-jobs";

function stop(message: string): never {
	console.error(`Local Nonchalant did not start: ${message}`);
	process.exit(1);
}

export default defineNitroPlugin((nitroApp) => {
	let config: ReturnType<typeof loadLocalConfig>;
	try {
		config = loadLocalConfig();
	} catch (error) {
		stop(error instanceof LocalConfigError ? error.message : "invalid configuration");
	}
	process.env.CAPTION_JOBS_DISPATCH = "local";

	let worker: LocalCaptionWorker | null = null;
	verifyLocalProject(config)
		.then(() => {
			if (config.allowPaidLlmCalls) {
				const db = createCaptionJobDb();
				const log = (message: string, detail?: Record<string, unknown>) => console.error(message, detail);
				worker = new LocalCaptionWorker({
					// Historical imported jobs are never reserved or claimed.
					processTask: (taskId) => processLocalCaptionTask(taskId, processCaptionTask, db, { log }),
					reserve: () => reserveLocalCaptionTasks(db, log),
					concurrency: config.workerConcurrency,
					log: (message, detail) => console.error(message, detail),
				});
				setLocalCaptionWorker(worker);
				worker.start();
			}
			markLocalReady();
			console.log(`Local Nonchalant ready on ${config.publicApiUrl.origin}`);
			console.log(`Supabase project: ${config.projectRef} (approved). Bucket: ${config.bucket} (private).`);
			console.log(config.allowPaidLlmCalls
				? `Caption worker running (concurrency ${config.workerConcurrency}). Paid AI calls are ON.`
				: "Paid AI calls are OFF. Uploads work; caption generation is refused (503).");
		})
		.catch((error) => {
			stop(error instanceof LocalConfigError ? error.message : `startup check failed (${error?.name ?? "error"})`);
		});

	nitroApp.hooks.hook("close", async () => {
		await worker?.stop();
	});
});
