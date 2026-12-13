import { defineEventHandler, getRouterParam, getQuery, setResponseHeader } from 'h3'
import { authenticateRequest } from '../../../../utils/authenticate-request'
import { getMatrixResults } from '../../../../utils/matrix-jobs'
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return getMatrixResults(
    await authenticateRequest(event),
    getRouterParam(event, 'id'),
    Math.max(0, Math.min(100000, Number(getQuery(event).offset) || 0))
  )
})
