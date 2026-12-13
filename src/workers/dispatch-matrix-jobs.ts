import { dispatchMatrixJobs } from '../utils/matrix-job-dispatch'
export async function handler() {
  await dispatchMatrixJobs()
}
