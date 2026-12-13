import { createClient } from '@supabase/supabase-js'
import type { Database, Json } from '../types/supabase'
import type { MatrixPlan, MatrixState } from '../types/matrix-jobs'
export type MatrixTaskRow = {
  id: string
  job_id: string
  position: number
  plan: MatrixPlan
  state: MatrixState
  status: 'queued' | 'running' | 'completed' | 'failed'
  attempts: number
  error: string | null
  lease_token: string | null
  lease_expires_at: string | null
}
export type MatrixJobRow = {
  id: string
  user_id: string
  request: Json
  context: Json
  created_at: string
  idempotency_key: string
}
type Table<T> = { Row: T; Insert: Partial<T>; Update: Partial<T>; Relationships: [] }
// Migration-local extension, matching the existing Quick Study convention.
// Replace with generated target types after applying migration 029.
export type MatrixDatabase = {
  public: {
    Tables: Database['public']['Tables'] & {
      matrix_jobs: Table<MatrixJobRow>
      matrix_tasks: Table<Omit<MatrixTaskRow, 'plan' | 'state'> & { plan: Json; state: Json }>
      ops_runs: Table<{ id: string; profile_id: string; status: string }>
      ops_run_images: Table<{ id: string; ops_run_id: string; image_id: string | null }>
    }
    Views: Database['public']['Views']
    Enums: Database['public']['Enums']
    CompositeTypes: Database['public']['CompositeTypes']
    Functions: Database['public']['Functions'] & {
      matrix_job_progress: { Args: { p_job_id: string; p_user_id: string }; Returns: Json }
      matrix_job_result_chunks: {
        Args: { p_job_id: string; p_user_id: string; p_offset: number; p_limit: number }
        Returns: Json
      }
      submit_matrix_job: {
        Args: { p_user_id: string; p_key: string; p_request: Json; p_context: Json }
        Returns: string
      }
      dispatch_matrix_tasks: { Args: { p_job_id: string | null }; Returns: { task_id: string }[] }
      claim_matrix_task: { Args: { p_task_id: string }; Returns: Json }
      checkpoint_matrix_task: {
        Args: { p_task_id: string; p_lease_token: string; p_state: Json }
        Returns: boolean
      }
      fail_matrix_task: {
        Args: {
          p_task_id: string
          p_lease_token: string
          p_error: string
          p_retryable: boolean
          p_failure_state: Json
        }
        Returns: boolean
      }
    }
  }
}
export function createMatrixJobDb() {
  const url = process.env.SUPABASE_URL,
    key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('Matrix workers require Supabase backend credentials')
  return createClient<MatrixDatabase>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (url, init) =>
        fetch(url, {
          ...init,
          signal: init?.signal
            ? AbortSignal.any([init.signal, AbortSignal.timeout(15000)])
            : AbortSignal.timeout(15000),
        }),
    },
  })
}
export type MatrixJobDb = ReturnType<typeof createMatrixJobDb>
