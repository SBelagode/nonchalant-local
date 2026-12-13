import { request as httpsRequest } from 'node:https'
import type { RunStepInput, RunStepResult } from '../types/matrix-jobs'
import {
  matrixGetStudentBrainOutputText,
  matrixGetTopByVelocityText,
  matrixGetTopByVolumeText,
  matrixGetRecentlyAddedText,
  matrixGetActiveMemoriesText,
  matrixGetPersistentMemoriesText,
  matrixGetDormantMemoriesText,
} from './matrix-student-brain'
export type MatrixContext = {
  images: Record<
    string,
    { url: string | null; image_description: string | null; additional_context: string | null }
  >
  terms: { term: string; definition: string }[]
  captionExamples: { caption: string; explanation: string }[]
  communityContexts: { content: string }[]
  destinations?: Record<string, unknown>
  profileRevisions?: Record<string, string | null>
}
// node:https avoids undici's five-minute response-header deadline. The worker's
// signal is an absolute deadline covering preparation and the entire response.
function postModel(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal: AbortSignal
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpsRequest(
      new URL(url),
      {
        method: 'POST',
        headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
        signal,
      },
      (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (chunk) => {
          text += chunk
        })
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }))
        res.on('error', reject)
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}
type ProviderType = 'openai' | 'grok' | 'gemini'

const providerFor = (providerModelId: string): ProviderType => {
  if (providerModelId.startsWith('grok')) return 'grok'
  if (providerModelId.startsWith('gemini')) return 'gemini'
  return 'openai'
}

const ENV_KEY: Record<ProviderType, string> = {
  openai: 'OPENAI_API_KEY',
  grok: 'X_AI_KEY',
  gemini: 'GOOGLE_AI_API_KEY',
}

const sample = <T>(rows: T[], count: number): T[] => {
  if (rows.length <= count) return rows
  const copy = [...rows]
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy.slice(0, count)
}

const VARIABLE_PATTERN = /\$\{([^}]+)\}/g

// Resolves every ${...} placeholder we know how to fill. Unknown placeholders
// are left untouched so the user can see they were not substituted.
const buildResolver = (opts: {
  priorOutputs: Record<string, string>
  imageDescription: string
  imageAdditionalContext: string
  terms: { term: string; definition: string }[]
  captionExamples: { caption: string; explanation: string }[]
  communityContexts: { content: string }[]
  studentBrainOutput: string | null
  topByVelocity: string | null
  topByVolume: string | null
  recentlyAdded: string | null
  activeMemories: string | null
  persistentMemories: string | null
  dormantMemories: string | null
}) => {
  const formatTerms = (rows: { term: string; definition: string }[]) =>
    rows.map((t) => `${t.term}: ${t.definition}`).join('\n')
  const formatCaptions = (rows: { caption: string; explanation: string }[]) =>
    rows.map((c) => `"${c.caption}" (${c.explanation})`).join('\n')
  const formatContexts = (rows: { content: string }[]) =>
    rows
      .map((c) => c.content)
      .filter(Boolean)
      .join('\n')

  return (variableName: string): string | null => {
    // An explicit named binding (used by the typed-operations surface) wins
    // first — INCLUDING names that look like step tokens: the ops page's
    // flavor-derived pipelines pass slots like "step1Output" verbatim, and the
    // legacy number-keyed lookup below would miss them and silently return ''.
    if (Object.prototype.hasOwnProperty.call(opts.priorOutputs, variableName)) {
      return opts.priorOutputs[variableName]
    }

    // Legacy chiltrix convention: priorOutputs keyed by step number — the
    // token may be a plain number ("8") or a letter-suffixed insert ("7a").
    const stepMatch = variableName.match(/^step(\d+[a-z]*)Output$/)
    if (stepMatch) return opts.priorOutputs[stepMatch[1]] ?? ''

    switch (variableName) {
      case 'imageDescription':
        return opts.imageDescription
      case 'imageAdditionalContext':
        return opts.imageAdditionalContext
      case 'allTerms':
        return formatTerms(opts.terms)
      case 'tenRandomTerms':
        return formatTerms(sample(opts.terms, 10))
      case 'allCaptionExamples':
        return formatCaptions(opts.captionExamples)
      case 'tenRandomCaptionExamples':
        return formatCaptions(sample(opts.captionExamples, 10))
      case 'allCommunityContexts':
        return formatContexts(opts.communityContexts)
      case 'tenRandomCommunityContexts':
        return formatContexts(sample(opts.communityContexts, 10))
      case 'fiveRelevantCommunityContexts':
        return formatContexts(sample(opts.communityContexts, 5))
      case 'studentBrainOutput':
        return opts.studentBrainOutput
      case 'topByVelocity':
        return opts.topByVelocity
      case 'topByVolume':
        return opts.topByVolume
      case 'recentlyAdded':
        return opts.recentlyAdded
      case 'activeMemories':
        return opts.activeMemories
      case 'persistentMemories':
        return opts.persistentMemories
      case 'dormantMemories':
        return opts.dormantMemories
      case 'startRandomizeLines':
      case 'endRandomizeLines':
        return ''
      default:
        return null
    }
  }
}

const substitute = (text: string, resolve: (name: string) => string | null): string =>
  text.replace(VARIABLE_PATTERN, (full, name: string) => {
    const value = resolve(name.trim())
    return value === null ? full : value
  })

const parseResponse = (data: unknown, provider: ProviderType): string => {
  const d = data as Record<string, unknown>
  if (provider === 'gemini') {
    const parts = (d?.candidates as { content?: { parts?: { text?: string }[] } }[])?.[0]?.content
      ?.parts
    const text = Array.isArray(parts)
      ? parts
          .map((p) => p?.text ?? '')
          .filter(Boolean)
          .join('\n')
      : ''
    return text.trim()
  }
  const choices = d?.choices as { message?: { content?: string }; text?: string }[] | undefined
  return (choices?.[0]?.message?.content ?? choices?.[0]?.text ?? '').trim()
}

export async function runMatrixModel(
  input: RunStepInput,
  context: MatrixContext,
  signal: AbortSignal
): Promise<RunStepResult> {
  const provider = providerFor(input.providerModelId)
  const apiKey =
    process.env[ENV_KEY[provider]] ?? (provider === 'grok' ? process.env.XAI_API_KEY : undefined)
  if (!apiKey) {
    return {
      ok: false,
      error: `Missing ${ENV_KEY[provider]} in the server environment. Add it locally or to the deployed branch environment variables, then rebuild or restart, to run ${provider} steps.`,
    }
  }

  const image = context.images[input.imageId ?? ''] ?? {
    url: null,
    image_description: null,
    additional_context: null,
  }
  const terms = { data: context.terms },
    captionExamples = { data: context.captionExamples },
    communityContexts = { data: context.communityContexts }

  // The resolver is synchronous, so fetch the Student Brain payload up front —
  // and only when a prompt actually references it, since it's a network call.
  // The ops page can send the slot itself (switched off, or a saved Sidechat
  // clustering); the resolver reads priorOutputs first, so skip the fetch.
  let studentBrainOutput: string | null = null
  if (
    !Object.prototype.hasOwnProperty.call(input.priorOutputs, 'studentBrainOutput') &&
    (input.userPrompt.includes('${studentBrainOutput}') ||
      input.systemPrompt.includes('${studentBrainOutput}'))
  ) {
    try {
      studentBrainOutput = await matrixGetStudentBrainOutputText()
    } catch (e) {
      return {
        ok: false,
        error: `Unable to resolve \${studentBrainOutput}: ${
          e instanceof Error ? e.message : String(e)
        }. Set STUDENT_BRAIN_API_URL, STUDENT_BRAIN_CLIENT_ID, and STUDENT_BRAIN_CLIENT_SECRET in the server environment.`,
      }
    }
  }

  let topByVelocity: string | null = null
  if (
    !Object.prototype.hasOwnProperty.call(input.priorOutputs, 'topByVelocity') &&
    (input.userPrompt.includes('${topByVelocity}') ||
      input.systemPrompt.includes('${topByVelocity}'))
  ) {
    try {
      topByVelocity = await matrixGetTopByVelocityText()
    } catch (e) {
      return {
        ok: false,
        error: `Unable to resolve \${topByVelocity}: ${
          e instanceof Error ? e.message : String(e)
        }. Set STUDENT_BRAIN_API_URL, STUDENT_BRAIN_CLIENT_ID, and STUDENT_BRAIN_CLIENT_SECRET in the server environment.`,
      }
    }
  }

  let topByVolume: string | null = null
  if (
    !Object.prototype.hasOwnProperty.call(input.priorOutputs, 'topByVolume') &&
    (input.userPrompt.includes('${topByVolume}') || input.systemPrompt.includes('${topByVolume}'))
  ) {
    try {
      topByVolume = await matrixGetTopByVolumeText()
    } catch (e) {
      return {
        ok: false,
        error: `Unable to resolve \${topByVolume}: ${
          e instanceof Error ? e.message : String(e)
        }. Set STUDENT_BRAIN_API_URL, STUDENT_BRAIN_CLIENT_ID, and STUDENT_BRAIN_CLIENT_SECRET in the server environment.`,
      }
    }
  }

  let recentlyAdded: string | null = null
  if (
    !Object.prototype.hasOwnProperty.call(input.priorOutputs, 'recentlyAdded') &&
    (input.userPrompt.includes('${recentlyAdded}') ||
      input.systemPrompt.includes('${recentlyAdded}'))
  ) {
    try {
      recentlyAdded = await matrixGetRecentlyAddedText()
    } catch (e) {
      return {
        ok: false,
        error: `Unable to resolve \${recentlyAdded}: ${
          e instanceof Error ? e.message : String(e)
        }. Set STUDENT_BRAIN_API_URL, STUDENT_BRAIN_CLIENT_ID, and STUDENT_BRAIN_CLIENT_SECRET in the server environment.`,
      }
    }
  }

  let activeMemories: string | null = null
  if (
    !Object.prototype.hasOwnProperty.call(input.priorOutputs, 'activeMemories') &&
    (input.userPrompt.includes('${activeMemories}') ||
      input.systemPrompt.includes('${activeMemories}'))
  ) {
    try {
      activeMemories = await matrixGetActiveMemoriesText()
    } catch (e) {
      return {
        ok: false,
        error: `Unable to resolve \${activeMemories}: ${
          e instanceof Error ? e.message : String(e)
        }. Set STUDENT_BRAIN_API_URL, STUDENT_BRAIN_CLIENT_ID, and STUDENT_BRAIN_CLIENT_SECRET in the server environment.`,
      }
    }
  }

  let persistentMemories: string | null = null
  if (
    !Object.prototype.hasOwnProperty.call(input.priorOutputs, 'persistentMemories') &&
    (input.userPrompt.includes('${persistentMemories}') ||
      input.systemPrompt.includes('${persistentMemories}'))
  ) {
    try {
      persistentMemories = await matrixGetPersistentMemoriesText()
    } catch (e) {
      return {
        ok: false,
        error: `Unable to resolve \${persistentMemories}: ${
          e instanceof Error ? e.message : String(e)
        }. Set STUDENT_BRAIN_API_URL, STUDENT_BRAIN_CLIENT_ID, and STUDENT_BRAIN_CLIENT_SECRET in the server environment.`,
      }
    }
  }

  let dormantMemories: string | null = null
  if (
    !Object.prototype.hasOwnProperty.call(input.priorOutputs, 'dormantMemories') &&
    (input.userPrompt.includes('${dormantMemories}') ||
      input.systemPrompt.includes('${dormantMemories}'))
  ) {
    try {
      dormantMemories = await matrixGetDormantMemoriesText()
    } catch (e) {
      return {
        ok: false,
        error: `Unable to resolve \${dormantMemories}: ${
          e instanceof Error ? e.message : String(e)
        }. Set STUDENT_BRAIN_API_URL, STUDENT_BRAIN_CLIENT_ID, and STUDENT_BRAIN_CLIENT_SECRET in the server environment.`,
      }
    }
  }

  const resolve = buildResolver({
    priorOutputs: input.priorOutputs,
    imageDescription: image.image_description ?? '',
    imageAdditionalContext: image.additional_context ?? '',
    terms: (terms.data ?? []) as { term: string; definition: string }[],
    captionExamples: (captionExamples.data ?? []) as {
      caption: string
      explanation: string
    }[],
    communityContexts: (communityContexts.data ?? []) as { content: string }[],
    studentBrainOutput,
    topByVelocity,
    topByVolume,
    recentlyAdded,
    activeMemories,
    persistentMemories,
    dormantMemories,
  })

  const resolvedUserPrompt = substitute(input.userPrompt, resolve)
  const resolvedSystemPrompt = substitute(input.systemPrompt, resolve)

  const includeImage = input.includeImage && Boolean(image.url)
  const useTemperature = input.isTemperatureSupported
  const temperature = input.temperature ?? 0.7

  try {
    let url: string
    let headers: Record<string, string>
    let body: unknown

    if (provider === 'gemini') {
      url = `https://generativelanguage.googleapis.com/v1beta/models/${input.providerModelId}:generateContent?key=${apiKey}`
      headers = { 'Content-Type': 'application/json' }
      const parts: unknown[] = [
        {
          text: resolvedSystemPrompt
            ? `System: ${resolvedSystemPrompt}\n\nUser: ${resolvedUserPrompt}`
            : resolvedUserPrompt,
        },
      ]
      if (includeImage && image.url) {
        const res = await fetch(image.url, { signal })
        const buf = Buffer.from(await res.arrayBuffer()).toString('base64')
        parts.push({ inline_data: { mime_type: 'image/jpeg', data: buf } })
      }
      body = {
        contents: [{ role: 'user', parts }],
        generationConfig: {
          ...(useTemperature ? { temperature } : {}),
          // Gemini 2.5 models spend hidden "thinking" tokens from this same
          // budget. 8192 was enough until multi-set caption steps (3 register
          // sets × per-caption cast/allusion JSON) — thinking + full answer
          // overflowed it. Ceiling, not target: unused budget costs nothing.
          maxOutputTokens: input.maxOutputTokens ?? 32768,
        },
      }
    } else {
      url =
        provider === 'grok'
          ? 'https://api.x.ai/v1/chat/completions'
          : 'https://api.openai.com/v1/chat/completions'
      headers = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      }
      const userContent: unknown[] = [{ type: 'text', text: resolvedUserPrompt }]
      if (includeImage && image.url) {
        userContent.push({ type: 'image_url', image_url: { url: image.url } })
      }
      const usesMaxCompletionTokens =
        /^o\d/.test(input.providerModelId) || input.providerModelId.startsWith('gpt-5')
      body = {
        model: input.providerModelId,
        messages: [
          { role: 'system', content: resolvedSystemPrompt },
          { role: 'user', content: userContent },
        ],
        ...(useTemperature ? { temperature } : {}),
        ...(input.reasoningEffort && usesMaxCompletionTokens
          ? { reasoning_effort: input.reasoningEffort }
          : {}),
        // Reasoning models (o*/gpt-5*) also pay for hidden reasoning out of
        // max_completion_tokens — same larger budget as diagnoseJokeAction.
        // Non-reasoning cap is a ceiling, not a target: multi-candidate JSON
        // steps (2 rated captions × 8 candidates) overflow 2000.
        ...(usesMaxCompletionTokens
          ? { max_completion_tokens: input.maxOutputTokens ?? 16000 }
          : { max_tokens: input.maxOutputTokens ?? 8000 }),
      }
    }

    const response = await postModel(url, headers, JSON.stringify(body), signal)

    if (response.status < 200 || response.status >= 300) {
      let detail = response.text
      try {
        const parsed = JSON.parse(response.text)
        detail = parsed?.error?.message ?? parsed?.error ?? response.text
      } catch {
        // keep raw text
      }
      throw Object.assign(new Error(`${provider} API error (${response.status})`), {
        statusCode: response.status,
      })
    }

    let data: unknown
    try {
      data = JSON.parse(response.text)
    } catch {
      return {
        ok: false,
        error: `${provider} returned a ${response.status} whose body was not JSON: ${response.text.slice(0, 300)}`,
        resolvedUserPrompt,
        resolvedSystemPrompt,
      }
    }
    const text = parseResponse(data, provider)
    if (!text) {
      // OpenAI delivers safety refusals in message.refusal with content null —
      // surface the actual refusal text instead of a mystery empty output.
      const refusal = (data as { choices?: { message?: { refusal?: string } }[] })?.choices?.[0]
        ?.message?.refusal
      if (refusal) {
        return {
          ok: false,
          error: `${provider} refused: ${refusal}`,
          resolvedUserPrompt,
          resolvedSystemPrompt,
        }
      }
      return {
        ok: false,
        error: `${provider} returned no readable output.`,
        resolvedUserPrompt,
        resolvedSystemPrompt,
      }
    }
    // A response cut off by the token cap parses as broken JSON downstream
    // with no hint why — surface it as an explicit error instead.
    const finishReason =
      provider === 'gemini'
        ? (data as { candidates?: { finishReason?: string }[] })?.candidates?.[0]?.finishReason
        : (data as { choices?: { finish_reason?: string }[] })?.choices?.[0]?.finish_reason
    if (finishReason === 'MAX_TOKENS' || finishReason === 'length') {
      return {
        ok: false,
        error: `${provider} output was cut off by the max-token limit — the step's output (plus any hidden reasoning) needs a bigger budget or a shorter prompt.`,
        resolvedUserPrompt,
        resolvedSystemPrompt,
      }
    }
    return { ok: true, text, resolvedUserPrompt, resolvedSystemPrompt }
  } catch (err) {
    // Retry classification stays in the worker. Keep rendered prompts with the
    // private result record, never in logs or public upstream error messages.
    throw Object.assign(err instanceof Error ? err : new Error('Provider request failed'), {
      resolvedUserPrompt,
      resolvedSystemPrompt,
    })
  }
}
