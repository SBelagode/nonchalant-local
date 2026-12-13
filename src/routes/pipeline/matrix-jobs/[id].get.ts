import { defineEventHandler, getRouterParam, setResponseHeader } from 'h3'
import { authenticateRequest } from '../../../utils/authenticate-request'
import { getMatrixJob } from '../../../utils/matrix-jobs'
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return getMatrixJob(await authenticateRequest(event), getRouterParam(event, 'id'))
})
