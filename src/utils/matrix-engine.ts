import type {
  MatrixNode,
  MatrixPlan,
  MatrixState,
  ValueRef,
  RunStepInput,
  RunStepResult,
  MatrixRecord,
} from '../types/matrix-jobs'
import { advanceReverseWorkflow } from './matrix-reverse'
import { matrixOpsTransforms } from './matrix-ops-transforms'
import { finalCaptions, quickStudyRows } from './matrix-export'
export const promptString = (value: unknown): string =>
  typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2)
export function parseMatrixJson(value: unknown): any {
  if (typeof value !== 'string') return value
  const s = value
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```\s*$/, '')
    .trim()
  try {
    return JSON.parse(s)
  } catch {}
  const a = s.search(/[[{]/),
    b = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'))
  try {
    return JSON.parse(s.slice(a, b + 1))
  } catch {
    throw Object.assign(new Error('Step returned invalid JSON'), { statusCode: 422 })
  }
}
export const hasTransform = (name: string) =>
  name === 'reverse-v1' ||
  name === 'identity-v1' ||
  name === 'json-v1' ||
  Object.prototype.hasOwnProperty.call(matrixOpsTransforms, name)
function resolve(ref: ValueRef, state: MatrixState): unknown {
  if (ref.node in state.failures) throw new Error(`Dependency ${ref.node} failed`)
  let value = state.values[ref.node]
  if (ref.path?.length) {
    value = parseMatrixJson(value)
    for (const part of ref.path) value = value?.[part]
  }
  if (value == null) value = ref.fallback
  if (value === undefined) throw new Error(`Dependency ${ref.node} is unavailable`)
  return ref.json ? JSON.stringify(value, null, 2) : value
}
function inputs(node: MatrixNode, state: MatrixState) {
  const values = { ...node.constants }
  for (const [key, ref] of Object.entries(node.bindings ?? {})) values[key] = resolve(ref, state)
  return values
}
const isFan = (x: any): boolean =>
  x && typeof x === 'object' && typeof x.text === 'string' && 'item' in x && 'label' in x
const source = (x: any) => (isFan(x) ? x.item : x)
function label(x: any): string {
  const m = source(x),
    orig = m?.item ?? m
  const text =
    typeof orig === 'string'
      ? orig
      : (orig?.context ?? orig?.content ?? orig?.text ?? JSON.stringify(orig))
  const v = m?.visual_connection?.score,
    e = m?.emotional_connection?.score,
    r = m?.relevance_score
  const score =
    v != null || e != null ? ` [v:${v ?? '?'} e:${e ?? '?'}]` : r != null ? ` [score:${r}]` : ''
  return (String(text).length > 90 ? `${String(text).slice(0, 90)}…` : String(text)) + score
}
export function failedNode(state: MatrixState, node: MatrixNode, message: string): MatrixState {
  const next = structuredClone(state)
  next.failures[node.key] = message
  next.records.push({ key: node.key, ok: false, error: message, durationMs: 0 })
  next.cursor++
  delete next.branches
  return next
}
export type ModelCall = (input: RunStepInput) => Promise<RunStepResult>
// All transformations are pure and versioned. Each turn executes at most one
// external model call, including fan-out branches, then yields a checkpoint.
export async function advanceMatrixPlan(
  plan: MatrixPlan,
  previous: MatrixState,
  call: ModelCall
): Promise<MatrixState> {
  if (plan.nodes[0]?.transform === 'reverse-v1') return advanceReverseWorkflow(plan, previous, call)
  let state = structuredClone(previous)
  const written = (key: string) => {
    state.writtenKeys ??= []
    if (!state.writtenKeys.includes(key)) state.writtenKeys.push(key)
  }
  while (state.cursor < plan.nodes.length) {
    const node = plan.nodes[state.cursor]
    let values: Record<string, unknown>
    try {
      values = inputs(node, state)
    } catch (e) {
      state = failedNode(state, node, (e as Error).message)
      continue
    }
    if (node.transform) {
      try {
        if (node.transform === 'identity-v1') state.values[node.key] = values.value ?? null
        else if (node.transform === 'json-v1')
          state.values[node.key] = parseMatrixJson(values.value)
        else state.values[node.key] = matrixOpsTransforms[node.transform](values)
        written(node.key)
        state.cursor++
      } catch (e) {
        state = failedNode(state, node, (e as Error).message)
      }
      continue
    }
    const input = structuredClone(node.input!)
    input.priorOutputs = {
      ...input.priorOutputs,
      ...Object.fromEntries(Object.entries(values).map(([k, v]) => [k, promptString(v)])),
    }
    if (node.templateBindings) {
      try {
        const template = Object.fromEntries(
          Object.entries(node.templateBindings).map(([k, v]) => [
            k,
            promptString(resolve(v, state)),
          ])
        )
        input.userPrompt = input.userPrompt.replace(
          /\{\{\s*([A-Z_]+)\s*\}\}/g,
          (full, key) => template[key] ?? full
        )
        if (/\{\{\s*[A-Z_]+\s*\}\}/.test(input.userPrompt))
          throw new Error('An execution template contains unresolved placeholders')
      } catch (e) {
        state = failedNode(state, node, (e as Error).message)
        continue
      }
    }
    let items: any[] | undefined, index: number | undefined, item: any
    if (node.fanOutOver) {
      try {
        items = parseMatrixJson(values[node.fanOutOver])
        if (!Array.isArray(items)) throw new Error('Fan-out input must be a list')
        if (items.length > 1000) throw new Error('Fan-out exceeds 1000 branches')
      } catch (e) {
        state = failedNode(state, node, (e as Error).message)
        continue
      }
      state.branches ??= []
      index = state.branches.length
      if (index >= items.length) {
        state.values[node.key] = state.branches
        written(node.key)
        delete state.branches
        state.cursor++
        continue
      }
      item = items[index]
      for (const [slot, key] of Object.entries(node.bundleSlots ?? {}))
        input.priorOutputs[slot] = promptString(item?.bundle?.[key])
      if (!(node.fanOutOver in (node.bundleSlots ?? {})))
        input.priorOutputs[node.fanOutOver] = isFan(item)
          ? `Columbia moment:\n${promptString(item.item)}\n\nReaction:\n${item.text}`
          : promptString(item)
    }
    const started = Date.now()
    const result = await call(input)
    const record: MatrixRecord = {
      ...result,
      input: {
        imageId: input.imageId,
        providerModelId: input.providerModelId,
        temperature: input.temperature,
        includeImage: input.includeImage,
        reasoningEffort: input.reasoningEffort,
        maxOutputTokens: input.maxOutputTokens,
      },
      key: node.key,
      durationMs: Date.now() - started,
      priorOutputs: input.priorOutputs,
      ...(index === undefined ? {} : { branchIndex: index, branchLabel: label(item) }),
    }
    state.records.push(record)
    if (items) {
      const text = result.ok ? (result.text ?? '') : `⚠ ${result.error ?? 'failed'}`
      const bundle = { ...(isFan(item) ? (item.bundle ?? {}) : {}) }
      if (!('moment' in bundle)) bundle.moment = source(item)
      bundle[node.outputName ?? node.key] = text
      state.branches!.push({ label: label(item), item: source(item), text, bundle })
      if (!result.ok) state.failures[`${node.key}[${index}]`] = result.error ?? 'Branch failed'
      if (state.branches!.length === items.length) {
        state.values[node.key] = state.branches
        written(node.key)
        delete state.branches
        state.cursor++
      }
    } else if (result.ok) {
      state.values[node.key] = result.text ?? ''
      written(node.key)
      state.cursor++
    } else {
      state.failures[node.key] = result.error ?? 'Step failed'
      state.cursor++
    }
    return state
  }
  return state
}
export function addMatrixCompletion(
  plan: MatrixPlan,
  state: MatrixState,
  userId: string,
  imageUrl: string
) {
  if (state.cursor < plan.nodes.length) return state
  let profileCard: unknown
  if (plan.saveProfile && !Object.keys(state.failures).length) {
    try {
      profileCard = parseMatrixJson(state.values[plan.saveProfile.lastNode])
      const card = profileCard
      if (!card || typeof card !== 'object') throw new Error('Search card is not an object')
    } catch {
      state.failures.profile = 'The final preprocessing step did not return a valid search card'
    }
  }
  const reverse = plan.nodes[0]?.transform === 'reverse-v1'
  const workflow = reverse
    ? (plan.nodes[0].constants!.workflow as import('./matrix-reverse').ReverseWorkflow)
    : undefined
  const picks = (state.values.picks ?? []) as import('./matrix-reverse').R2Pick[]
  const jokes = (state.values.jokesByKey ?? {}) as Record<string, { caption: string }[]>
  const results = reverse
    ? ((state.values.results ?? []) as { image_key: string; caption: string }[]).map(
        (result, index) => {
          const image = workflow!.catalog.find((entry) => entry.key === result.image_key)?.image
          const owner = picks.find((pick) =>
            (jokes[pick.pickKey] ?? []).some((joke) => joke.caption === result.caption)
          )
          return {
            imageKey: result.image_key,
            imageId: image?.id ?? '',
            imageUrl: image?.url ?? '',
            caption: result.caption,
            rank: index + 1,
            entity: owner?.entity ?? '',
            emotionalAlignment: owner?.emotional_alignment ?? 0,
          }
        }
      )
    : []
  const archiveOutputs = reverse
    ? {
        ...state.values,
        picks: picks.map((pick) => pick.raw),
        jokesByKey: state.values.archivedJokesByImage ?? {},
        results,
      }
    : undefined
  const value = reverse ? results : state.values[plan.nodes.at(-1)?.key ?? '']
  const { captions, warning } = finalCaptions(value)

  return {
    ...state,
    completion: {
      captions,
      warning,
      ...(archiveOutputs ? { archiveOutputs } : {}),
      ...(profileCard ? { profileCard } : {}),
      finalOutput: typeof value === 'string' ? value : JSON.stringify(value ?? null),
      exportRows: reverse
        ? results.flatMap((result) =>
            quickStudyRows([result.caption], {
              imageUrl: result.imageUrl,
              flavorId: plan.meta?.flavorId ?? '',
              flavorName: plan.meta?.flavorName ?? '',
              userId,
            })
          )
        : quickStudyRows(captions, {
            imageUrl,
            flavorId: plan.meta?.flavorId ?? '',
            flavorName: plan.meta?.flavorName ?? '',
            userId,
          }),
    },
  }
}
