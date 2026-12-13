import {
  defineEventHandler,
  readBody,
  getRequestHeader,
  setResponseStatus,
  setResponseHeader,
} from 'h3'
import { authenticateRequest } from '../../utils/authenticate-request'
import { normalizeMatrixRequest, submitMatrixJob } from '../../utils/matrix-jobs'
export default defineEventHandler(async (event) => {
  const principal = await authenticateRequest(event)
  const request = normalizeMatrixRequest(await readBody(event))
  const job = await submitMatrixJob(principal, request, getRequestHeader(event, 'idempotency-key'))
  setResponseStatus(event, 202)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  setResponseHeader(event, 'Location', job.statusUrl)
  return job
})
