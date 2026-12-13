import { defineEventHandler, getQuery, setResponseHeader } from 'h3'
import { authenticateRequest } from '../../utils/authenticate-request'
import { listMatrixJobs } from '../../utils/matrix-jobs'
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return listMatrixJobs(
    await authenticateRequest(event),
    Math.max(0, Math.min(100000, Number(getQuery(event).offset) || 0))
  )
})
