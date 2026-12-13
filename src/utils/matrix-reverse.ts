import type {
  MatrixPlan,
  MatrixState,
  RunStepInput,
  RunStepResult,
  MatrixRecord,
} from '../types/matrix-jobs'
export type ReverseStep = {
  id: number
  orderBy: number
  description: string
  systemPrompt: string
  userPrompt: string
  providerModelId: string
  isTemperatureSupported: boolean
  temperature: number | null
  includeImage: boolean
  isHidden: boolean
}

export type ReverseImage = {
  id: string
  url: string
  additionalContext: string | null
  celebrityRecognition: string | null
}

const parseJsonLoose = (value: string): any => {
  const cleaned = value
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim()
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tryParse = (s: string): any => {
    try {
      return JSON.parse(s)
    } catch {
      return undefined
    }
  }
  let out = tryParse(cleaned)
  if (out !== undefined) return out
  const start = cleaned.search(/[[{]/)
  const end = Math.max(cleaned.lastIndexOf(']'), cleaned.lastIndexOf('}'))
  const sub = start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned
  out = tryParse(sub)
  return out === undefined ? null : out
}

export type R2Pick = {
  image_key: string
  // Unique per selection entry — image_key alone is not: POV-first flavors may
  // cast the same image for two POVs. All per-pick state keys on this.
  pickKey: string
  imageId: string
  entity: string
  is_default_pov: boolean
  emotional_alignment: number
  reason: string
  format_reason: string
  posture_anchor: string | null
  posture_reason: string | null
  reaction_anchor: string | null
  reaction_reason: string | null
  role_anchor: string | null
  role_reason: string | null
  // the selector's full entry, passed through to the caption step so each
  // recipe's R2 can hand its R3 whatever payload shape that R3 expects
  raw: Record<string, unknown>
}

export type Joke = { caption: string; reason: string }

// Tolerant caption extraction across recipe output shapes: 1517-style
// [{jokes: [{caption, reason}]}], 1528-style {captions: [{caption,
// fit_reason, ...}]}, or a bare array of caption entries.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const extractJokes = (parsed: any): Joke[] => {
  const fromArr = (arr: unknown): Joke[] =>
    Array.isArray(arr)
      ? arr
          .filter((j) => typeof (j as Joke)?.caption === 'string')
          .map((j) => ({
            caption: String((j as Record<string, unknown>).caption),
            reason: String(
              (j as Record<string, unknown>).reason ??
                (j as Record<string, unknown>).fit_reason ??
                (j as Record<string, unknown>).focus_entity ??
                ''
            ),
          }))
      : []
  if (Array.isArray(parsed)) {
    const nested = parsed.flatMap((p) => fromArr((p as Record<string, unknown>)?.jokes))
    return nested.length ? nested : fromArr(parsed)
  }
  if (parsed && typeof parsed === 'object') {
    const captions = fromArr(parsed.captions)
    return captions.length ? captions : fromArr(parsed.jokes)
  }
  return []
}

export type R3State = {
  status: 'idle' | 'loading' | 'done' | 'error'
  raw?: string
  jokes?: Joke[]
  error?: string
}

// Hidden caption writer: caption-first flavors write captions upstream
// (image-free) and the casting step copies them verbatim into each
// selected_images entry's jokes field — lift them in CODE, no relay LLM call.
export const liftJokesFromPicks = (picks: R2Pick[]): Record<string, Joke[]> => {
  const out: Record<string, Joke[]> = {}
  for (const pick of picks) {
    const jokes = extractJokes(pick.raw)
    if (jokes.length) out[pick.pickKey] = jokes
  }
  return out
}

// Live runs key jokes by PICK (two POVs may share an image); the archive and
// the inspector's trace views key them by IMAGE. Merge back for archiving.
export const archiveJokesByImage = (
  picks: R2Pick[],
  jokesByPick: Record<string, Joke[]>
): Record<string, Joke[]> => {
  const out: Record<string, Joke[]> = {}
  for (const pick of picks) {
    for (const joke of jokesByPick[pick.pickKey] ?? []) {
      ;(out[pick.image_key] ??= []).push(joke)
    }
  }
  return out
}

export type RankedResult = { image_key: string; caption: string }

type Profile = { stepOutputs: Record<string, string> }
export type ReverseWorkflow = {
  moment: string
  start: number
  analysis: string
  lenses: string
  picks: R2Pick[]
  jokesByKey: Record<string, Joke[]>
  focusEntity: string
  r1Step: ReverseStep | null
  middleSteps: ReverseStep[]
  r2Step: ReverseStep | null
  r3Step: ReverseStep | null
  r4Step: ReverseStep | null
  activePreSteps: ReverseStep[]
  catalog: { key: string; image: ReverseImage; card: unknown }[]
  profiles: Record<string, Profile>
  anyImageId: string
  topN: number
  persistStudy?: { flavorId: number; rankStepId: number }
}
class ReplayYield extends Error {}
export async function advanceReverseWorkflow(
  plan: MatrixPlan,
  previous: MatrixState,
  call: (input: RunStepInput) => Promise<RunStepResult>
): Promise<MatrixState> {
  const data = plan.nodes[0].constants!.workflow as ReverseWorkflow
  const {
    r1Step,
    middleSteps,
    r2Step,
    r3Step,
    r4Step,
    activePreSteps,
    catalog,
    profiles,
    anyImageId,
  } = data
  const state = structuredClone(previous)
  const setMiddleStates = (_update: (prev: any) => any) => {}
  let replayIndex = 0,
    called = false
  let branchContext: { index: number; label: string; key: string } | undefined
  const execStep = async (
    step: ReverseStep,
    imageId: string,
    priorOutputs: Record<string, string>
  ): Promise<string> => {
    const index = replayIndex++
    const saved = previous.records[index]
    if (saved) {
      if (!saved.ok) throw new Error(saved.error ?? 'Step failed')
      return saved.text ?? ''
    }
    if (called) throw new ReplayYield()
    const input: RunStepInput = {
      imageId,
      priorOutputs,
      systemPrompt: step.systemPrompt,
      userPrompt: step.userPrompt,
      providerModelId: step.providerModelId,
      temperature: step.temperature,
      includeImage: step.includeImage,
      isTemperatureSupported: step.isTemperatureSupported,
    }
    const started = Date.now(),
      result = await call(input)
    called = true
    state.records.push({
      ...result,
      key: `step${step.orderBy}`,
      durationMs: Date.now() - started,
      priorOutputs,
      ...(branchContext
        ? {
            branchIndex: branchContext.index,
            branchLabel: branchContext.label,
            branchKey: branchContext.key,
          }
        : {}),
      input: {
        imageId: input.imageId,
        providerModelId: input.providerModelId,
        temperature: input.temperature,
        includeImage: input.includeImage,
      },
      stepId: step.id,
      stepOrder: step.orderBy,
      title: step.description,
    } as MatrixRecord)
    if (!result.ok) state.failures[`call${index}`] = result.error ?? 'Step failed'
    // Yield immediately, before any subsequent pure work can fail and obscure
    // this successful provider response. The next invocation replays it.
    throw new ReplayYield()
  }
  const execR1Core = async (momentText: string): Promise<string> => {
    const step = r1Step
    if (!step) throw new Error('R1 step is missing from this flavor.')
    // Hidden analyzer: downstream steps get an empty moment analysis.
    if (step.isHidden) return ''
    if (!anyImageId) throw new Error('Pick an image set first.')
    return execStep(step, anyImageId, { momentInput: momentText })
  }

  // Run the middle steps (between R1 and the selector) in order; each sees
  // momentInput, momentAnalysis, and earlier middle outputs. Returns the LAST
  // visible one's output. Also drives the per-step UI states.
  const execMiddleCore = async (
    momentText: string,
    momentAnalysis: string,
    chosenEntity: string
  ): Promise<string> => {
    const visible = middleSteps.filter((s) => !s.isHidden)
    if (!visible.length) return ''
    if (!anyImageId) throw new Error('Pick an image set first.')
    const priors: Record<string, string> = {
      momentInput: momentText,
      momentAnalysis,
      focusEntity: chosenEntity,
    }
    let last = ''
    for (const step of visible) {
      setMiddleStates((prev) => ({ ...prev, [step.id]: { status: 'loading' } }))
      try {
        const text = await execStep(step, anyImageId, { ...priors })
        priors[String(step.orderBy)] = text
        last = text
        setMiddleStates((prev) => ({
          ...prev,
          [step.id]: { status: 'done', text },
        }))
      } catch (err) {
        setMiddleStates((prev) => ({
          ...prev,
          [step.id]: {
            status: 'error',
            error: err instanceof Error ? err.message : 'Lens step failed.',
          },
        }))
        throw err
      }
    }
    return last
  }

  const execR2Core = async (
    momentText: string,
    momentAnalysis: string,
    associationLenses: string
  ): Promise<{ text: string; picks: R2Pick[]; dropped: number }> => {
    const step = r2Step
    if (!step) throw new Error('R2 step is missing from this flavor.')
    if (!anyImageId) throw new Error('Pick an image set first.')
    if (!catalog.length) {
      throw new Error('No profiled images in this set — run preprocessing first.')
    }
    // Hidden selector: every profiled image passes through to the caption
    // step, with no per-image reasoning.
    if (step.isHidden) {
      return {
        text: '(R2 hidden — every profiled image was passed through)',
        picks: catalog.map((e, i) => ({
          image_key: e.key,
          pickKey: `${e.key}#${i}`,
          imageId: e.image.id,
          entity: '',
          is_default_pov: false,
          emotional_alignment: 1,
          reason: 'R2 hidden — no selection was run',
          format_reason: '',
          posture_anchor: null,
          posture_reason: null,
          reaction_anchor: null,
          reaction_reason: null,
          role_anchor: null,
          role_reason: null,
          raw: {},
        })),
        dropped: 0,
      }
    }
    const catalogJson = JSON.stringify(
      catalog.map((e) => ({ image_key: e.key, ...(e.card as object) })),
      null,
      2
    )
    const text = await execStep(step, anyImageId, {
      momentInput: momentText,
      momentAnalysis,
      imageCatalog: catalogJson,
      associationLenses,
    })
    const parsed = parseJsonLoose(text)
    const rawPicks: unknown[] = Array.isArray(parsed?.selected_images) ? parsed.selected_images : []
    const byKey = new Map(catalog.map((e) => [e.key, e]))
    // Mechanical backstop: only keys that exist in the catalog survive.
    const picks: R2Pick[] = []
    let dropped = 0
    for (const raw of rawPicks) {
      const p = raw as Record<string, unknown>
      const entry = byKey.get(String(p.image_key))
      if (!entry) {
        dropped += 1
        continue
      }
      picks.push({
        image_key: entry.key,
        pickKey: `${entry.key}#${picks.length}`,
        imageId: entry.image.id,
        entity: String(p.entity ?? ''),
        is_default_pov: Boolean(p.is_default_pov),
        emotional_alignment: Number(p.emotional_alignment ?? 0),
        reason: String(p.reason ?? ''),
        format_reason: String(p.format_reason ?? ''),
        posture_anchor: p.posture_anchor == null ? null : String(p.posture_anchor),
        posture_reason: p.posture_reason == null ? null : String(p.posture_reason),
        reaction_anchor: p.reaction_anchor == null ? null : String(p.reaction_anchor),
        reaction_reason: p.reaction_reason == null ? null : String(p.reaction_reason),
        role_anchor: p.role_anchor == null ? null : String(p.role_anchor),
        role_reason: p.role_reason == null ? null : String(p.role_reason),
        raw: p,
      })
    }
    return { text, picks, dropped }
  }

  const execR3Core = async (
    momentText: string,
    pick: R2Pick
  ): Promise<{ text: string; jokes: Joke[] }> => {
    const step = r3Step
    if (!step) throw new Error('R3 step is missing from this flavor.')
    const profile = profiles[pick.imageId]
    if (!profile) throw new Error('No profile for this image.')
    // The caption step's mapping input. If the selector emitted an r3_payload
    // (recipe-specific shape, e.g. the scene recipe's S9-style scored
    // mapping), pass it through verbatim; otherwise reconstruct the 1517
    // Context Selection shape with ONE moment and ONE pre-qualified entity.
    const pairSelection = pick.raw.r3_payload
      ? JSON.stringify(pick.raw.r3_payload, null, 2)
      : JSON.stringify(
          {
            relevant_cu_context_selected: [
              {
                context: momentText,
                entities: [
                  {
                    entity: pick.entity,
                    is_default_pov: pick.is_default_pov,
                    emotional_alignment: pick.emotional_alignment,
                    reason: pick.reason,
                    posture_anchor: pick.posture_anchor,
                    posture_reason: pick.posture_reason,
                    reaction_anchor: pick.reaction_anchor,
                    reaction_reason: pick.reaction_reason,
                    role_anchor: pick.role_anchor,
                    role_reason: pick.role_reason,
                  },
                ],
              },
            ],
          },
          null,
          2
        )
    // Profile outputs resolve BOTH as ${stepNOutput} (numeric keys, matching
    // each preprocessing step's position) and as the legacy named slots.
    const profilePriors: Record<string, string> = {}
    for (const preStep of activePreSteps) {
      profilePriors[String(preStep.orderBy)] = profile.stepOutputs[String(preStep.orderBy)] ?? ''
    }
    const text = await execStep(step, pick.imageId, {
      ...profilePriors,
      imageScenePack: profilePriors['1'] ?? '',
      imageInterpretation: profilePriors['2'] ?? '',
      imagePunchlineConstraint: profilePriors['3'] ?? '',
      pairSelection,
      momentInput: momentText,
    })
    const jokes = extractJokes(parseJsonLoose(text))
    if (!jokes.length) {
      throw new Error('The caption writer returned no parsable jokes.')
    }
    return { text, jokes }
  }

  // jokesByKey is keyed by PICK (pickKey), not image — two POVs may share an
  // image, and each pick's jokes must stay its own candidate for the ranker.
  const execR4Core = async (
    picks: R2Pick[],
    jokesByKey: Record<string, Joke[]>,
    topNValue: number
  ): Promise<{ text: string; results: RankedResult[] }> => {
    const step = r4Step
    if (!step) throw new Error('R4 step is missing from this flavor.')
    if (!anyImageId) throw new Error('Pick an image set first.')
    const candidates = picks
      .filter((p) => jokesByKey[p.pickKey]?.length)
      .map((p) => ({
        image_key: p.image_key,
        entity: p.entity,
        emotional_alignment: p.emotional_alignment,
        jokes: jokesByKey[p.pickKey],
      }))
    if (!candidates.length) throw new Error('No caption results to rank.')
    // Hidden ranker: keep captions unranked, one per image per round, capped
    // at topN.
    if (step.isHidden) {
      const results: RankedResult[] = []
      for (let level = 0; results.length < topNValue; level += 1) {
        let added = false
        for (const c of candidates) {
          const joke = c.jokes[level]
          if (!joke || results.length >= topNValue) continue
          results.push({ image_key: c.image_key, caption: joke.caption })
          added = true
        }
        if (!added) break
      }
      if (!results.length) throw new Error('No captions to keep.')
      return { text: '(R4 hidden — captions kept unranked)', results }
    }
    const text = await execStep(step, anyImageId, {
      allCaptionResults: JSON.stringify(candidates, null, 2),
      topN: String(topNValue),
    })
    const parsed = parseJsonLoose(text)
    const valid = new Set(picks.map((p) => p.image_key))
    // Mechanical backstops: keys must exist, captions must be verbatim from
    // that image's jokes (merged across the picks sharing it), no duplicate
    // caption strings, cap at topN.
    const jokesByImage: Record<string, Joke[]> = {}
    for (const c of candidates) {
      ;(jokesByImage[c.image_key] ??= []).push(...c.jokes)
    }
    const seenCaptions = new Set<string>()
    const results: RankedResult[] = []
    for (const raw of Array.isArray(parsed) ? parsed : []) {
      const r = raw as RankedResult
      if (typeof r?.caption !== 'string') continue
      const key = String(r.image_key)
      if (!valid.has(key)) continue
      const isVerbatim = (jokesByImage[key] ?? []).some((j) => j.caption === r.caption)
      if (!isVerbatim || seenCaptions.has(r.caption)) continue
      seenCaptions.add(r.caption)
      results.push({ image_key: key, caption: r.caption })
      if (results.length >= topNValue) break
    }
    if (!results.length) {
      throw new Error('The ranker returned no parsable results.')
    }
    return { text, results }
  }

  try {
    const momentText = data.moment
    let analysis = data.analysis
    if (data.start <= 1) analysis = await execR1Core(momentText)
    state.values.momentInput = momentText
    state.values.momentAnalysis = analysis
    let lenses = data.lenses
    if (data.start <= 1.5) lenses = await execMiddleCore(momentText, analysis, data.focusEntity)
    state.values.associationLenses = lenses
    let picks = data.picks
    if (data.start <= 2) picks = (await execR2Core(momentText, analysis, lenses)).picks
    if (picks.length > 1000) throw new Error('The selector exceeded 1000 caption branches')
    state.values.picks = picks
    if (!picks.length) {
      state.values.noFit = true
      state.values.results = []
      state.cursor = 1
      return state
    }
    const jokesByKey: Record<string, Joke[]> = {}
    if (r3Step?.isHidden) Object.assign(jokesByKey, liftJokesFromPicks(picks))
    else if (data.start <= 3) {
      for (const [index, pick] of picks.entries()) {
        branchContext = { index, label: pick.image_key, key: pick.pickKey }
        try {
          jokesByKey[pick.pickKey] = (await execR3Core(momentText, pick)).jokes
          state.values.jokesByKey = jokesByKey
        } catch (error) {
          if (error instanceof ReplayYield) throw error
          state.failures[`pick:${pick.pickKey}`] = (error as Error).message
        } finally {
          branchContext = undefined
        }
      }
    } else Object.assign(jokesByKey, data.jokesByKey)
    state.values.jokesByKey = jokesByKey
    state.values.archivedJokesByImage = archiveJokesByImage(picks, jokesByKey)
    const { results } = await execR4Core(picks, jokesByKey, data.topN)
    state.values.results = results
    state.cursor = 1
  } catch (error) {
    if (error instanceof ReplayYield) return state
    state.failures.reverse = (error as Error).message
    state.cursor = 1
  }
  return state
}
