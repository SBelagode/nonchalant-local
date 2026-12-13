import { processMatrixTask, handler } from './matrix-jobs'
import { runMatrixModel } from '../utils/matrix-model'
import { tryDispatchMatrixJobs } from '../utils/matrix-job-dispatch'
import type { MatrixJobDb } from '../utils/matrix-job-db'
jest.mock('../utils/matrix-model', () => ({ runMatrixModel: jest.fn() }))
jest.mock('../utils/matrix-job-dispatch', () => ({ tryDispatchMatrixJobs: jest.fn() }))
const task = {
  id: 'task',
  job_id: 'job',
  lease_token: 'lease',
  plan: { key: 'one', nodes: [{ key: 'a', input: { imageId: null, priorOutputs: {} } }] },
  state: { cursor: 0, values: {}, records: [], failures: {} },
}
function db() {
  return { rpc: jest.fn().mockResolvedValue({ data: true, error: null }) } as unknown as MatrixJobDb
}
beforeEach(() => jest.clearAllMocks())
it('ignores a duplicate delivery without executing a model', async () => {
  const database = db()
  jest.mocked(database.rpc).mockResolvedValueOnce({ data: null, error: null } as any)
  await processMatrixTask('task', database)
  expect(runMatrixModel).not.toHaveBeenCalled()
})
it('checkpoints with the claimed lease and dispatches continuation only after commit', async () => {
  const database = db()
  jest.mocked(database.rpc).mockResolvedValueOnce({
    data: { task, userId: 'user', context: { images: {} } },
    error: null,
  } as any)
  jest.mocked(runMatrixModel).mockResolvedValue({ ok: true, text: 'answer' })
  await processMatrixTask('task', database)
  expect(database.rpc).toHaveBeenNthCalledWith(
    2,
    'checkpoint_matrix_task',
    expect.objectContaining({
      p_task_id: 'task',
      p_lease_token: 'lease',
      p_state: expect.objectContaining({ cursor: 1 }),
    })
  )
  expect(tryDispatchMatrixJobs).toHaveBeenCalledWith('job', database)
})
it('does not dispatch work after losing its lease', async () => {
  const database = db()
  jest
    .mocked(database.rpc)
    .mockResolvedValueOnce({
      data: { task, userId: 'user', context: { images: {} } },
      error: null,
    } as any)
    .mockResolvedValueOnce({ data: false, error: null } as any)
  jest.mocked(runMatrixModel).mockResolvedValue({ ok: true, text: 'answer' })
  await processMatrixTask('task', database)
  expect(tryDispatchMatrixJobs).not.toHaveBeenCalled()
})
it('records bounded retry metadata without exposing the upstream error', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {})
  const database = db()
  jest.mocked(database.rpc).mockResolvedValueOnce({
    data: { task, userId: 'user', context: { images: {} } },
    error: null,
  } as any)
  jest
    .mocked(runMatrixModel)
    .mockRejectedValue({ statusCode: 429, message: 'private prompt and credentials' })
  await processMatrixTask('task', database)
  expect(database.rpc).toHaveBeenNthCalledWith(
    2,
    'fail_matrix_task',
    expect.objectContaining({
      p_retryable: true,
      p_error: 'Model step failed (upstream status 429)',
    })
  )
  expect(JSON.stringify(log.mock.calls)).not.toContain('private')
  log.mockRestore()
})
it('returns partial SQS failures for malformed messages', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => {})
  expect(await handler({ Records: [{ messageId: 'bad', body: 'not json' }] })).toEqual({
    batchItemFailures: [{ itemIdentifier: 'bad' }],
  })
  log.mockRestore()
})
