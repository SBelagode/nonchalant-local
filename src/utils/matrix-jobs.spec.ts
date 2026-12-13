import { ownedMatrixJob, submitMatrixJob, normalizeMatrixRequest } from './matrix-jobs'
import type { MatrixJobDb } from './matrix-job-db'
import type { MatrixRequest } from '../types/matrix-jobs'
import { createRequestDbContext } from './request-db-context'
jest.mock('./matrix-job-dispatch', () => ({ tryDispatchMatrixJobs: jest.fn() }))
jest.mock('./request-db-context', () => ({ createRequestDbContext: jest.fn() }))
const actor = {
  type: 'user' as const,
  userId: '00000000-0000-4000-8000-000000000001',
  token: 'private-jwt',
}
const id = '00000000-0000-4000-8000-000000000002'
function database(data: unknown) {
  const query: any = {}
  for (const method of ['select', 'eq']) query[method] = jest.fn(() => query)
  query.maybeSingle = jest.fn(async () => ({ data, error: null }))
  return { db: { from: jest.fn(() => query) } as unknown as MatrixJobDb, query }
}
it('scopes all status and result lookups to the authenticated owner', async () => {
  const { db, query } = database(null)
  await expect(ownedMatrixJob(actor, id, db)).rejects.toMatchObject({ statusCode: 404 })
  expect(query.eq).toHaveBeenCalledWith('user_id', actor.userId)
})
it('does not allow a machine token to access user jobs', async () => {
  const { db } = database(null)
  await expect(
    ownedMatrixJob(
      { type: 'machine', authClientRowId: 1, clientId: 'client', token: 'token', scopes: [] },
      id,
      db
    )
  ).rejects.toMatchObject({ statusCode: 403 })
  expect(db.from).not.toHaveBeenCalled()
})
it('rejects changed input reuse before reading input tables', async () => {
  const { db } = database({ id, request: { label: 'old' } })
  await expect(
    submitMatrixJob(actor, { label: 'new' } as MatrixRequest, 'same-key', db)
  ).rejects.toMatchObject({ statusCode: 409 })
  expect(createRequestDbContext).not.toHaveBeenCalled()
})
it('rejects protocol-relative recovery paths and unsupported transform names', () => {
  expect(() =>
    normalizeMatrixRequest({ version: 1, label: 'test', sourcePath: '//external.test', plans: [] })
  ).toThrow()
  expect(() =>
    normalizeMatrixRequest({
      version: 1,
      label: 'test',
      sourcePath: '/',
      plans: [{ key: 'a', nodes: [{ key: 'a', transform: 'constructor' }] }],
    })
  ).toThrow()
})
