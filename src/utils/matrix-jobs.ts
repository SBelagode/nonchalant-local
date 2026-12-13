import { isDeepStrictEqual } from 'node:util'
import { createError } from 'h3'
import { z } from 'zod'
import type { AuthPrincipal } from './authenticate-request'
import { createRequestDbContext } from './request-db-context'
import { createMatrixJobDb, type MatrixJobDb } from './matrix-job-db'
import type {
  MatrixRequest,
  MatrixPlan,
  MatrixJob,
  MatrixTask,
  MatrixState,
} from '../types/matrix-jobs'
import type { Json } from '../types/supabase'
import type { MatrixContext } from './matrix-model'
import { hasTransform } from './matrix-engine'
import { tryDispatchMatrixJobs } from './matrix-job-dispatch'
const ref = z
  .object({
    node: z.string().min(1),
    path: z.array(z.string()).optional(),
    json: z.boolean().optional(),
    fallback: z.unknown().optional(),
  })
  .strict()
export const matrixStepSchema = z
  .object({
    imageId: z.string().uuid().nullable(),
    systemPrompt: z.string().max(1000000),
    userPrompt: z.string().max(1000000),
    providerModelId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/),
    temperature: z.number().min(0).max(2).nullable(),
    includeImage: z.boolean(),
    isTemperatureSupported: z.boolean(),
    priorOutputs: z.record(z.string()),
    reasoningEffort: z.enum(['low', 'medium', 'high']).nullish(),
    maxOutputTokens: z.number().int().positive().max(200000).nullish(),
  })
  .strict()
const node = z
  .object({
    key: z.string().min(1).max(200),
    title: z.string().optional(),
    input: matrixStepSchema.optional(),
    bindings: z.record(ref).optional(),
    templateBindings: z.record(ref).optional(),
    transform: z.string().optional(),
    constants: z.record(z.unknown()).optional(),
    fanOutOver: z.string().optional(),
    bundleSlots: z.record(z.string()).optional(),
    outputName: z.string().optional(),
    stepId: z.number().int().positive().optional(),
    stepOrder: z.number().int().optional(),
    saveOutput: z
      .object({
        flavorId: z.number().int().positive(),
        stepId: z.number().int().positive(),
        modelId: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .strict()
const schema = z
  .object({
    version: z.literal(1),
    label: z.string().min(1).max(300),
    sourcePath: z
      .string()
      .regex(/^\/(?!\/)/)
      .max(1000),
    plans: z
      .array(
        z
          .object({
            key: z.string().min(1).max(300),
            imageId: z.string().uuid().nullable().optional(),
            nodes: z.array(node).min(1).max(500),
            seeds: z.record(z.unknown()).optional(),
            view: z
              .object({
                kind: z.string().max(100),
                key: z.string().max(1000),
                signature: z.string().max(200),
              })
              .strict()
              .optional(),
            saveProfile: z
              .object({
                flavorId: z.number().int().positive(),
                promptHash: z.string().max(200),
                lastNode: z.string(),
              })
              .strict()
              .optional(),
            archive: z
              .object({ runId: z.string().uuid(), runImageId: z.string().uuid() })
              .strict()
              .optional(),
            meta: z.object({ flavorId: z.number(), flavorName: z.string() }).strict().optional(),
          })
          .strict()
      )
      .min(1)
      .max(1000),
  })
  .strict()
export function normalizeMatrixRequest(value: unknown): MatrixRequest {
  const parsed = schema.safeParse(value)
  if (!parsed.success)
    throw createError({
      statusCode: 400,
      message: 'Invalid Matrix execution plan',
      data: parsed.error.flatten(),
    })
  const request = parsed.data as MatrixRequest
  if (Buffer.byteLength(JSON.stringify(request)) > 4_000_000)
    throw createError({ statusCode: 413, message: 'Matrix plan exceeds 4 MB' })
  const planKeys = new Set<string>()
  let count = 0
  for (const plan of request.plans) {
    if (planKeys.has(plan.key))
      throw createError({ statusCode: 400, message: 'Duplicate plan key' })
    planKeys.add(plan.key)
    if (plan.saveProfile && !plan.imageId)
      throw createError({ statusCode: 400, message: 'Profile requires an image' })
    const reserved = new Set(['__proto__', 'prototype', 'constructor'])
    if (Object.keys(plan.seeds ?? {}).some((key) => reserved.has(key)))
      throw createError({ statusCode: 400, message: 'Invalid binding name' })
    const available = new Set(Object.keys(plan.seeds ?? {}))
    const keys = new Set<string>()
    for (const node of plan.nodes) {
      if (
        reserved.has(node.key) ||
        [...Object.keys(node.bindings ?? {}), ...Object.keys(node.constants ?? {})].some((key) =>
          reserved.has(key)
        )
      )
        throw createError({ statusCode: 400, message: 'Invalid binding name' })
      if (keys.has(node.key)) throw createError({ statusCode: 400, message: 'Duplicate step key' })
      keys.add(node.key)
      count++
      if (
        Boolean(node.input) === Boolean(node.transform) ||
        (node.transform && !hasTransform(node.transform))
      )
        throw createError({ statusCode: 400, message: 'Unknown execution handler' })
      for (const binding of Object.values({ ...node.bindings, ...node.templateBindings }))
        if (!available.has(binding.node))
          throw createError({
            statusCode: 400,
            message: `Missing or forward dependency ${binding.node}`,
          })
      if (node.saveOutput && (!node.input || node.input.imageId !== plan.imageId))
        throw createError({ statusCode: 400, message: 'Invalid output destination' })
      if (node.transform === 'reverse-v1') {
        if (plan.nodes.length !== 1)
          throw createError({
            statusCode: 400,
            message: 'Reverse workflows must be submitted as a complete plan',
          })
        validateReverseWorkflow(node.constants?.workflow)
      }
      available.add(node.key)
    }
  }
  if (count > 5000)
    throw createError({ statusCode: 400, message: 'A job may contain at most 5000 steps' })
  return request
}
function validateReverseWorkflow(value: unknown) {
  const reverseStep = z
    .object({
      id: z.number().int().positive(),
      orderBy: z.number().int(),
      description: z.string(),
      systemPrompt: z.string().max(1000000),
      userPrompt: z.string().max(1000000),
      providerModelId: matrixStepSchema.shape.providerModelId,
      temperature: z.number().nullable(),
      includeImage: z.boolean(),
      isTemperatureSupported: z.boolean(),
      isHidden: z.boolean(),
    })
    .strict()
  const pick = z
    .object({
      image_key: z.string(),
      pickKey: z.string(),
      imageId: z.string().uuid(),
      entity: z.string(),
      is_default_pov: z.boolean(),
      emotional_alignment: z.number(),
      reason: z.string(),
      format_reason: z.string(),
      posture_anchor: z.string().nullable(),
      posture_reason: z.string().nullable(),
      reaction_anchor: z.string().nullable(),
      reaction_reason: z.string().nullable(),
      role_anchor: z.string().nullable(),
      role_reason: z.string().nullable(),
      raw: z.record(z.unknown()),
    })
    .strict()
  const schema = z
    .object({
      moment: z.string().min(1),
      start: z.number().min(1).max(4),
      analysis: z.string(),
      lenses: z.string(),
      picks: z.array(pick).max(1000),
      jokesByKey: z.record(z.array(z.object({ caption: z.string(), reason: z.string() }))),
      focusEntity: z.string(),
      r1Step: reverseStep.nullable(),
      middleSteps: z.array(reverseStep).max(500),
      r2Step: reverseStep.nullable(),
      r3Step: reverseStep.nullable(),
      r4Step: reverseStep.nullable(),
      activePreSteps: z.array(reverseStep).max(500),
      catalog: z
        .array(
          z
            .object({
              key: z.string(),
              image: z
                .object({
                  id: z.string().uuid(),
                  url: z.string(),
                  additionalContext: z.string().nullable(),
                  celebrityRecognition: z.string().nullable(),
                })
                .strict(),
              card: z.unknown(),
            })
            .passthrough()
        )
        .max(1000),
      profiles: z.record(z.object({ stepOutputs: z.record(z.string()) }).passthrough()),
      anyImageId: z.string().uuid(),
      topN: z.number().int().min(1).max(100),
      persistStudy: z.object({ flavorId: z.number(), rankStepId: z.number() }).optional(),
    })
    .strict()
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw createError({ statusCode: 400, message: 'Invalid reverse workflow' })
  for (const raw of [
    parsed.data.r1Step,
    ...parsed.data.middleSteps,
    parsed.data.r2Step,
    parsed.data.r3Step,
    parsed.data.r4Step,
  ].filter(Boolean)) {
    const step = raw as Record<string, unknown>
    const model = matrixStepSchema.safeParse({
      imageId: parsed.data.anyImageId,
      systemPrompt: step.systemPrompt,
      userPrompt: step.userPrompt,
      providerModelId: step.providerModelId,
      temperature: step.temperature,
      includeImage: step.includeImage,
      isTemperatureSupported: step.isTemperatureSupported,
      priorOutputs: {},
    })
    if (!model.success)
      throw createError({ statusCode: 400, message: 'Invalid reverse model configuration' })
  }
}
function reverseImageIds(node: import('../types/matrix-jobs').MatrixNode): string[] {
  if (node.transform !== 'reverse-v1') return []
  const data = node.constants!.workflow as import('./matrix-reverse').ReverseWorkflow
  return [
    data.anyImageId,
    ...data.catalog.map((c) => c.image.id),
    ...data.picks.map((p) => p.imageId),
  ]
}
export function matrixUser(principal: AuthPrincipal) {
  if (principal.type !== 'user')
    throw createError({ statusCode: 403, message: 'Matrix jobs require a signed-in user' })
  return principal
}
export async function submitMatrixJob(
  principal: AuthPrincipal,
  request: MatrixRequest,
  key: string | undefined,
  db: MatrixJobDb = createMatrixJobDb()
) {
  const actor = matrixUser(principal)
  if (!key?.trim() || key.length > 200)
    throw createError({ statusCode: 400, message: 'Idempotency-Key must contain 1–200 characters' })
  const existing = await db
    .from('matrix_jobs')
    .select('id,request')
    .eq('user_id', actor.userId)
    .eq('idempotency_key', key.trim())
    .maybeSingle()
  if (existing.error) throw existing.error
  if (existing.data) {
    if (!isDeepStrictEqual(existing.data.request, request))
      throw createError({
        statusCode: 409,
        message: 'Idempotency key already used with different inputs',
      })
    await tryDispatchMatrixJobs(existing.data.id, db)
    return { jobId: existing.data.id, statusUrl: `/pipeline/matrix-jobs/${existing.data.id}` }
  }
  const context = createRequestDbContext(actor)
  const imageIds = [
    ...new Set(
      request.plans.flatMap((p) =>
        [p.imageId, ...p.nodes.flatMap((n) => [n.input?.imageId, ...reverseImageIds(n)])].filter(
          (id): id is string => Boolean(id)
        )
      )
    ),
  ]
  const snapshot: MatrixContext = {
    images: {},
    terms: [],
    captionExamples: [],
    communityContexts: [],
    destinations: {},
  }
  for (let offset = 0; offset < imageIds.length; offset += 100) {
    const ids = imageIds.slice(offset, offset + 100)
    const { data, error } = await context.supabase
      .from('images')
      .select('id,url,image_description,additional_context')
      .in('id', ids)
    if (error) throw error
    if (data.length !== ids.length)
      throw createError({ statusCode: 404, message: 'An image was not found or is inaccessible' })
    for (const image of data) snapshot.images[image.id] = image
  }
  // Read all prompt data with the caller's JWT. Only the authorized snapshot is
  // available to the worker; user/refresh tokens never enter durable storage.
  const corpus = await Promise.all([
    context.supabase.from('terms').select('term,definition'),
    context.supabase.from('caption_examples').select('caption,explanation'),
    context.supabase.from('community_contexts').select('content'),
  ])
  for (const result of corpus) if (result.error) throw result.error
  snapshot.terms = corpus[0].data
  snapshot.captionExamples = corpus[1].data
  snapshot.communityContexts = corpus[2].data
  const accessDb = context.supabase as unknown as MatrixJobDb
  const archives = request.plans.flatMap((plan) =>
    plan.archive ? [{ ...plan.archive, imageId: plan.imageId }] : []
  )
  const runIds = [...new Set(archives.map((a) => a.runId))],
    runImageIds = [...new Set(archives.map((a) => a.runImageId))]
  const runs = new Set<string>(),
    archiveImages = new Map<string, { ops_run_id: string; image_id: string | null }>()
  // Validate destinations in batches: accepting a large run must stay a short
  // request, rather than issuing one database round trip per model step.
  for (let offset = 0; offset < runIds.length; offset += 100) {
    const result = await accessDb
      .from('ops_runs')
      .select('id')
      .in('id', runIds.slice(offset, offset + 100))
      .eq('profile_id', actor.userId)
    if (result.error) throw result.error
    for (const row of result.data) runs.add(row.id)
  }
  for (let offset = 0; offset < runImageIds.length; offset += 100) {
    const result = await accessDb
      .from('ops_run_images')
      .select('id,ops_run_id,image_id')
      .in('id', runImageIds.slice(offset, offset + 100))
    if (result.error) throw result.error
    for (const row of result.data) archiveImages.set(row.id, row)
  }
  for (const archive of archives) {
    const image = archiveImages.get(archive.runImageId)
    if (
      !runs.has(archive.runId) ||
      !image ||
      image.ops_run_id !== archive.runId ||
      image.image_id !== archive.imageId
    )
      throw createError({ statusCode: 404, message: 'Archive destination was not found' })
  }
  const destinations = request.plans.flatMap((plan) =>
    plan.nodes.flatMap((node) => (node.saveOutput ? [node.saveOutput] : []))
  )
  const studies = request.plans.flatMap((plan) =>
    plan.nodes.flatMap((node) => {
      const workflow =
        node.transform === 'reverse-v1'
          ? (node.constants!.workflow as import('./matrix-reverse').ReverseWorkflow)
          : undefined
      return workflow?.persistStudy ? [workflow.persistStudy] : []
    })
  )
  const stepIds = [
    ...new Set([...destinations.map((d) => d.stepId), ...studies.map((d) => d.rankStepId)]),
  ]
  const steps = new Map<number, Record<string, unknown>>()
  for (let offset = 0; offset < stepIds.length; offset += 100) {
    const result = await context.supabase
      .from('humor_flavor_steps')
      .select('*')
      .in('id', stepIds.slice(offset, offset + 100))
    if (result.error) throw result.error
    for (const row of result.data) steps.set(row.id, row)
  }
  for (const destination of [
    ...destinations,
    ...studies.map((s) => ({ flavorId: s.flavorId, stepId: s.rankStepId })),
  ]) {
    const step = steps.get(destination.stepId)
    if (!step || step.humor_flavor_id !== destination.flavorId)
      throw createError({ statusCode: 404, message: 'Output destination was not found' })
    snapshot.destinations![`${destination.flavorId}:${destination.stepId}`] = step
  }
  const modelIds = [...new Set(destinations.map((d) => d.modelId))]
  for (let offset = 0; offset < modelIds.length; offset += 100) {
    const ids = modelIds.slice(offset, offset + 100),
      result = await context.supabase.from('llm_models').select('id').in('id', ids)
    if (result.error) throw result.error
    if (result.data.length !== ids.length)
      throw createError({ statusCode: 404, message: 'Output model was not found' })
  }
  const profilePlans = request.plans.filter((plan) => plan.saveProfile),
    profileFlavorIds = [...new Set(profilePlans.map((plan) => plan.saveProfile!.flavorId))]
  const visibleFlavors = new Set<number>()
  for (let offset = 0; offset < profileFlavorIds.length; offset += 100) {
    const result = await context.supabase
      .from('humor_flavors')
      .select('id')
      .in('id', profileFlavorIds.slice(offset, offset + 100))
    if (result.error) throw result.error
    for (const row of result.data) visibleFlavors.add(row.id)
  }
  snapshot.profileRevisions = {}
  for (const flavorId of profileFlavorIds) {
    if (!visibleFlavors.has(flavorId))
      throw createError({ statusCode: 404, message: 'Profile flavor was not found' })
    const images = profilePlans
      .filter((plan) => plan.saveProfile!.flavorId === flavorId)
      .map((plan) => plan.imageId!)
    for (const imageId of images) snapshot.profileRevisions[`${imageId}:${flavorId}`] = null
    for (let offset = 0; offset < images.length; offset += 100) {
      const result = await context.supabase
        .from('image_reaction_profiles')
        .select('image_id,modified_datetime_utc')
        .eq('humor_flavor_id', flavorId)
        .in('image_id', images.slice(offset, offset + 100))
      if (result.error) throw result.error
      for (const row of result.data)
        snapshot.profileRevisions[`${row.image_id}:${flavorId}`] = row.modified_datetime_utc
    }
  }
  const { data, error } = await db.rpc('submit_matrix_job', {
    p_user_id: actor.userId,
    p_key: key.trim(),
    p_request: request as unknown as Json,
    p_context: snapshot as unknown as Json,
  })
  if (error) {
    if (error.code === '22023') throw createError({ statusCode: 409, message: error.message })
    throw error
  }
  await tryDispatchMatrixJobs(data, db)
  return { jobId: data, statusUrl: `/pipeline/matrix-jobs/${data}` }
}
export async function ownedMatrixJob(
  principal: AuthPrincipal,
  id: string | undefined,
  db: MatrixJobDb
) {
  const user = matrixUser(principal)
  if (!z.string().uuid().safeParse(id).success)
    throw createError({ statusCode: 404, message: 'Job not found' })
  const { data, error } = await db
    .from('matrix_jobs')
    .select('*')
    .eq('id', id!)
    .eq('user_id', user.userId)
    .maybeSingle()
  if (error) throw error
  if (!data) throw createError({ statusCode: 404, message: 'Job not found' })
  return data
}
export function summarizeMatrixTasks(tasks: MatrixTask[]): Pick<MatrixJob, 'status' | 'progress'> {
  const completed = tasks.filter((t) => t.status === 'completed').length,
    failed = tasks.filter((t) => t.status === 'failed').length
  return {
    status:
      completed + failed === tasks.length
        ? failed
          ? completed
            ? 'partially_completed'
            : 'failed'
          : 'completed'
        : tasks.every((t) => t.status === 'queued' && !t.completedSteps && t.attempts === 0)
          ? 'queued'
          : 'running',
    progress: {
      total: tasks.length,
      completed,
      failed,
      completedSteps: tasks.reduce((n, t) => n + t.completedSteps, 0),
      totalSteps: tasks.reduce((n, t) => n + t.totalSteps, 0),
    },
  }
}
export async function getMatrixJob(
  principal: AuthPrincipal,
  id: string | undefined,
  db: MatrixJobDb = createMatrixJobDb()
): Promise<MatrixJob> {
  const job = await ownedMatrixJob(principal, id, db),
    request = job.request as unknown as MatrixRequest
  const { data, error } = await db.rpc('matrix_job_progress', {
    p_job_id: job.id,
    p_user_id: job.user_id,
  })
  if (error) throw error
  const tasks = data as unknown as MatrixTask[]
  return {
    jobId: job.id,
    label: request.label,
    sourcePath: request.sourcePath,
    createdAt: job.created_at,
    tasks,
    ...summarizeMatrixTasks(tasks),
  }
}
export async function getMatrixResults(
  principal: AuthPrincipal,
  id: string | undefined,
  offset: number,
  db: MatrixJobDb = createMatrixJobDb()
) {
  const job = await ownedMatrixJob(principal, id, db)
  const { data, error } = await db.rpc('matrix_job_result_chunks', {
    p_job_id: job.id,
    p_user_id: job.user_id,
    p_offset: offset,
    p_limit: 100,
  })
  if (error) throw error
  const chunks = (data ?? []) as unknown as unknown[]
  const page: unknown[] = []
  let bytes = 0
  for (const chunk of chunks) {
    const size = Buffer.byteLength(JSON.stringify(chunk))
    if (page.length && bytes + size > 4_000_000) break
    page.push(chunk)
    bytes += size
  }
  return {
    chunks: page,
    nextOffset: page.length < chunks.length || chunks.length === 100 ? offset + page.length : null,
  }
}

export async function listMatrixJobs(
  principal: AuthPrincipal,
  offset: number,
  db: MatrixJobDb = createMatrixJobDb()
) {
  const user = matrixUser(principal)
  const { data, error } = await db
    .from('matrix_jobs')
    .select('id,created_at,request')
    .eq('user_id', user.userId)
    .order('created_at', { ascending: false })
    .range(offset, offset + 24)
  if (error) throw error
  return {
    userId: user.userId,
    jobs: data.map((j) => ({
      jobId: j.id,
      createdAt: j.created_at,
      label: (j.request as unknown as MatrixRequest).label,
      sourcePath: (j.request as unknown as MatrixRequest).sourcePath,
    })),
    nextOffset: data.length === 25 ? offset + 25 : null,
  }
}
