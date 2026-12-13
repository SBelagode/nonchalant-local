import { SQSClient, SendMessageBatchCommand } from '@aws-sdk/client-sqs'
import type { MatrixJobDb } from './matrix-job-db'
import { createMatrixJobDb } from './matrix-job-db'

export async function dispatchMatrixJobs(jobId?: string, db: MatrixJobDb = createMatrixJobDb()) {
  const queueUrl = process.env.MATRIX_JOBS_QUEUE_URL
  if (!queueUrl) throw new Error('MATRIX_JOBS_QUEUE_URL is required')
  const { data, error } = await db.rpc('dispatch_matrix_tasks', {
    p_job_id: jobId ?? null,
  })
  if (error) throw error
  const sqs = new SQSClient({ maxAttempts: 2 })
  try {
    const sends: Promise<unknown>[] = []
    for (let offset = 0; offset < data.length; offset += 10) {
      sends.push(
        sqs
          .send(
            new SendMessageBatchCommand({
              QueueUrl: queueUrl,
              Entries: data.slice(offset, offset + 10).map(({ task_id }) => ({
                Id: task_id,
                MessageBody: JSON.stringify({ taskId: task_id }),
              })),
            }),
            { abortSignal: AbortSignal.timeout(10_000) }
          )
          .then((result) => {
            if (result.Failed?.length) throw new Error('Matrix queue dispatch failed')
          })
      )
    }
    const results = await Promise.allSettled(sends)
    const failure = results.find((result) => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
  } finally {
    sqs.destroy()
  }
}

export async function tryDispatchMatrixJobs(jobId: string, db: MatrixJobDb) {
  try {
    await dispatchMatrixJobs(jobId, db)
  } catch (error) {
    // Tasks are already committed. The scheduled dispatcher recovers failed sends.
    console.error('Matrix dispatch deferred to scheduled recovery', { jobId })
  }
}
