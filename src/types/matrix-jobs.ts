// Wire contract shared with Nonchalant's version-1 Matrix worker.
export type RunStepInput = {
  imageId: string | null
  systemPrompt: string
  userPrompt: string
  providerModelId: string
  temperature: number | null
  includeImage: boolean
  isTemperatureSupported: boolean
  priorOutputs: Record<string, string>
  reasoningEffort?: 'low' | 'medium' | 'high' | null
  maxOutputTokens?: number | null
}
export type RunStepResult = {
  ok: boolean
  text?: string
  error?: string
  resolvedUserPrompt?: string
  resolvedSystemPrompt?: string
  jobId?: string
}
export type ValueRef = { node: string; path?: string[]; json?: boolean; fallback?: unknown }
export type MatrixNode = {
  key: string
  title?: string
  input?: RunStepInput
  bindings?: Record<string, ValueRef>
  templateBindings?: Record<string, ValueRef>
  transform?: string
  constants?: Record<string, unknown>
  fanOutOver?: string
  bundleSlots?: Record<string, string>
  outputName?: string
  stepId?: number
  stepOrder?: number
  saveOutput?: { flavorId: number; stepId: number; modelId: number }
}
export type MatrixPlan = {
  key: string
  imageId?: string | null
  nodes: MatrixNode[]
  seeds?: Record<string, unknown>
  view?: { kind: string; key: string; signature: string }
  saveProfile?: { flavorId: number; promptHash: string; lastNode: string }
  meta?: { flavorId: number; flavorName: string }
  archive?: { runId: string; runImageId: string }
}
export type MatrixRequest = {
  version: 1
  label: string
  sourcePath: string
  plans: MatrixPlan[]
}
export type MatrixRecord = RunStepResult & {
  key: string
  branchIndex?: number
  branchLabel?: string
  branchKey?: string
  input?: Pick<
    RunStepInput,
    | 'imageId'
    | 'providerModelId'
    | 'temperature'
    | 'includeImage'
    | 'reasoningEffort'
    | 'maxOutputTokens'
  >
  stepId?: number
  stepOrder?: number
  title?: string
  durationMs: number
  priorOutputs?: Record<string, string>
}
export type MatrixState = {
  cursor: number
  values: Record<string, unknown>
  records: MatrixRecord[]
  failures: Record<string, string>
  writtenKeys?: string[]
  branches?: unknown[]
  completion?: {
    captions: string[]
    warning: string | null
    finalOutput: string
    exportRows: unknown[]
    profileCard?: unknown
  }
  captionIds?: string[]
}
export type MatrixTask = {
  plan?: MatrixPlan
  view?: MatrixPlan['view']
  id: string
  key: string
  status: 'queued' | 'running' | 'completed' | 'failed'
  attempts: number
  error: string | null
  updatedAt?: string
  completedSteps: number
  totalSteps: number
  state?: MatrixState
}
export type MatrixJob = {
  jobId: string
  label: string
  sourcePath: string
  createdAt: string
  status: 'queued' | 'running' | 'completed' | 'partially_completed' | 'failed'
  progress: {
    total: number
    completed: number
    failed: number
    completedSteps: number
    totalSteps: number
  }
  tasks: MatrixTask[]
}
