import { z } from 'zod'
import { createMatrixJobDb, type MatrixJobDb, type MatrixTaskRow } from '../utils/matrix-job-db'
import { advanceMatrixPlan, addMatrixCompletion } from '../utils/matrix-engine'
import { runMatrixModel, type MatrixContext } from '../utils/matrix-model'
import { tryDispatchMatrixJobs } from '../utils/matrix-job-dispatch'
import type { Json } from '../types/supabase'
export function classifyMatrixError(error: unknown) {
  const e = error as { statusCode?: number; status?: number; code?: string; name?: string }
  const status = e?.statusCode ?? e?.status
  const retryable =
    !['23503', '23502', '23514', '22P02', '42501'].includes(e?.code ?? '') &&
    (!status || [408, 409, 429].includes(status) || status >= 500)
  const message =
    e?.name === 'TimeoutError' || e?.name === 'AbortError'
      ? 'Model step exceeded its 10-minute deadline'
      : status
        ? `Model step failed (upstream status ${status})`
        : 'Model step failed before its result could be saved'
  return { retryable, message }
}
export async function processMatrixTask(taskId: string, db: MatrixJobDb = createMatrixJobDb()) {
  const claimed = await db.rpc('claim_matrix_task', { p_task_id: taskId })
  if (claimed.error) throw claimed.error
  if (!claimed.data) return
  const { task, userId, context } = claimed.data as unknown as {
    task: MatrixTaskRow
    userId: string
    context: MatrixContext
  }
  if (!task.lease_token) throw new Error('Missing worker lease')
  const complete = (state: typeof task.state) =>
    addMatrixCompletion(
      task.plan,
      state,
      userId,
      context.images[task.plan.imageId ?? '']?.url ?? ''
    )
  try {
    const signal = AbortSignal.timeout(10 * 60 * 1000)
    const state = complete(
      await advanceMatrixPlan(task.plan, task.state, (input) =>
        runMatrixModel(input, context, signal)
      )
    )
    const checkpoint = await db.rpc('checkpoint_matrix_task', {
      p_task_id: task.id,
      p_lease_token: task.lease_token,
      p_state: state as unknown as Json,
    })
    if (checkpoint.error) throw checkpoint.error
    if (checkpoint.data) await tryDispatchMatrixJobs(task.job_id, db)
  } catch (error) {
    const failure = classifyMatrixError(error)
    console.error('Matrix step failed', {
      jobId: task.job_id,
      taskId,
      classification: failure.retryable ? 'transient' : 'permanent',
    })
    const state = complete(
      await advanceMatrixPlan(task.plan, task.state, async () => ({
        ok: false,
        error: failure.message,
        resolvedUserPrompt: (error as { resolvedUserPrompt?: string })?.resolvedUserPrompt,
        resolvedSystemPrompt: (error as { resolvedSystemPrompt?: string })?.resolvedSystemPrompt,
      }))
    )
    const saved = await db.rpc('fail_matrix_task', {
      p_task_id: task.id,
      p_lease_token: task.lease_token,
      p_error: failure.message,
      p_retryable: failure.retryable,
      p_failure_state: state as unknown as Json,
    })
    if (saved.error) throw saved.error
    if (saved.data) await tryDispatchMatrixJobs(task.job_id, db)
  }
}
const message = z.object({ taskId: z.string().uuid() }).strict()
export async function handler(event: { Records: { messageId: string; body: string }[] }) {
  const batchItemFailures: { itemIdentifier: string }[] = []
  for (const record of event.Records) {
    try {
      await processMatrixTask(message.parse(JSON.parse(record.body)).taskId)
    } catch {
      console.error('Matrix queue delivery failed', { messageId: record.messageId })
      batchItemFailures.push({ itemIdentifier: record.messageId })
    }
  }
  return { batchItemFailures }
}
