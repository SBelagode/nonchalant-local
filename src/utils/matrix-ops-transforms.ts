// Version-1 pure Ops transforms, ported verbatim from Too Soon.
// Prompt definitions stay in the editor; the worker never evaluates submitted code.
// Tolerant JSON parse: accepts a value that's already parsed, or a string that
// may be wrapped in ```json fences. Returns null when it can't parse.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const parseJsonLoose = (value: unknown): any => {
  if (value != null && typeof value !== 'string') return value
  if (typeof value !== 'string') return null
  const cleaned = value
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim()
  const tryParse = (s: string): unknown => {
    try {
      return JSON.parse(s)
    } catch {
      return undefined
    }
  }
  let out = tryParse(cleaned)
  if (out !== undefined) return out
  // Extract the first JSON array/object substring (handles prose wrapping).
  const start = cleaned.search(/[[{]/)
  const end = Math.max(cleaned.lastIndexOf(']'), cleaned.lastIndexOf('}'))
  const sub = start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned
  out = tryParse(sub)
  if (out !== undefined) return out
  // Repair unquoted object keys ({ caption: ... } -> { "caption": ... }), a
  // common LLM slip when the prompt example used loose JSON.
  const repaired = sub.replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3')
  out = tryParse(repaired)
  return out !== undefined ? out : null
}

// Coerce any resolved value into a string suitable for prompt substitution.
const asPromptString = (value: unknown): string =>
  typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2)

const stringifyResult = (v: unknown): string =>
  v == null ? '(not run yet)' : typeof v === 'string' ? v : JSON.stringify(v, null, 2)

// A short label for one scored moment (used in fan-out result blocks).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const momentLabel = (m: any): string => {
  const orig = m?.item ?? m
  const text =
    typeof orig === 'string'
      ? orig
      : (orig?.context ?? orig?.content ?? orig?.text ?? JSON.stringify(orig))
  const v = m?.visual_connection?.score
  const e = m?.emotional_connection?.score
  const rel = m?.relevance_score
  const scores =
    v != null || e != null ? ` [v:${v ?? '?'} e:${e ?? '?'}]` : rel != null ? ` [score:${rel}]` : ''
  const s = String(text)
  return (s.length > 90 ? `${s.slice(0, 90)}…` : s) + scores
}

// One result row from a fan-out run: the source item, the model's output, and
// a `bundle` of named values accumulated along this branch (so a later fan-out
// can pull several per-branch values — e.g. alignment needs both the captions
// and the reaction for the same moment).
type FanResult = {
  label: string
  item: unknown
  text: string
  bundle?: Record<string, unknown>
}

const isFanResult = (x: unknown): x is FanResult =>
  !!x &&
  typeof x === 'object' &&
  'text' in x &&
  'item' in x &&
  'label' in x &&
  typeof (x as { text: unknown }).text === 'string'

// When fanning out, an item can be a raw moment (from a filter) OR an upstream
// branch result (from another fan-out). These extract the right pieces so a
// branch can flow through several ops.
const fanItemValue = (item: unknown): string =>
  isFanResult(item)
    ? `Columbia moment:\n${stringifyResult(item.item)}\n\nReaction:\n${item.text}`
    : asPromptString(item)

const fanItemLabel = (item: unknown): string =>
  isFanResult(item) ? momentLabel(item.item) : momentLabel(item)

const fanItemSource = (item: unknown): unknown => (isFanResult(item) ? item.item : item)

const applyRewrites = (text: string, rewrites: Record<string, string>): string => {
  let out = text
  for (const [oldVar, slot] of Object.entries(rewrites)) {
    out = out.split(`\${${oldVar}}`).join(`\${${slot}}`)
  }
  return out
}

export const matrixOpsTransforms: Record<string, (vals: Record<string, unknown>) => unknown> = {
  'ops-v1:1508:filter': (vals) => {
    const arr = parseJsonLoose(vals.relevantMoments)
    if (!Array.isArray(arr)) return []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    return arr.filter((m) => {
      const v = num(m?.visual_connection?.score)
      const e = num(m?.emotional_connection?.score)
      const rel = num(m?.relevance_score)
      // Prefer the two-axis scores when present; otherwise fall back to a
      // single relevance_score (which already is the higher of the two axes).
      const axes = [v, e].filter((n): n is number => n != null)
      const avg = axes.length ? axes.reduce((a, b) => a + b, 0) / axes.length : rel
      const max = axes.length ? Math.max(...axes) : rel
      if (avg == null && max == null) return false
      return (avg ?? 0) >= 0.7 || (max ?? 0) >= 0.7
    })
  },
  'ops-v1:1508:focus': (vals) => {
    const arr = Array.isArray(vals.strongMoments)
      ? vals.strongMoments
      : parseJsonLoose(vals.strongMoments)
    if (!Array.isArray(arr)) return []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    const HIGH = 0.7
    return arr.map((m) => {
      const v = num(m?.visual_connection?.score)
      const e = num(m?.emotional_connection?.score)
      let focus: string
      let basis: string
      if (v == null || e == null) {
        focus = 'both'
        basis = 'only a single score available'
      } else if (v >= HIGH && e >= HIGH) {
        focus = 'both'
        basis = `both strong (visual ${v}, emotional ${e})`
      } else if (v >= e) {
        focus = 'visual'
        basis = `visual ${v} ≥ emotional ${e}`
      } else {
        focus = 'emotional'
        basis = `emotional ${e} > visual ${v}`
      }
      return { ...m, focus, focus_basis: basis }
    })
  },
  'ops-v1:1508:extract': (vals) => {
    const branches = vals.captions
    if (!Array.isArray(branches)) return []
    return branches.map((b) => {
      const src = isFanResult(b) ? b.text : b
      const parsed = parseJsonLoose(src)
      const caps = Array.isArray(parsed)
        ? parsed
            .map((c) => (typeof c === 'string' ? c : c?.caption))
            .filter((c): c is string => typeof c === 'string' && c.length > 0)
        : []
      const cleanText = JSON.stringify(caps, null, 2)
      const base = isFanResult(b) ? b : { label: '', item: b, text: '', bundle: {} }
      return {
        ...base,
        text: cleanText,
        bundle: { ...(base.bundle ?? {}), captions: cleanText },
      }
    })
  },
  'ops-v1:1508:collect': (vals) => {
    const toArr = (x: unknown): unknown[] => (Array.isArray(x) ? x : [])
    const aB = toArr(vals.alignment)
    const cB = toArr(vals.clarity)
    const rB = toArr(vals.recoverability)
    const norm = (s: unknown) =>
      String(s ?? '')
        .toLowerCase()
        .replace(/[‘’‚‛`´]/g, "'")
        .replace(/[“”„]/g, '"')
        .replace(/\s+/g, ' ')
        .trim()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const momentObj = (branch: unknown): any => {
      const b = branch as { item?: unknown; bundle?: { moment?: unknown } }
      return b?.item ?? b?.bundle?.moment ?? null
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const momentText = (m: any): string => {
      const orig = m?.item ?? m
      if (typeof orig === 'string') return orig
      return String(orig?.context ?? orig?.content ?? JSON.stringify(orig ?? ''))
    }
    // Focus from the moment's own field, or derived from its scores when the
    // field is missing (e.g. branches generated before Decide focus existed).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const focusOf = (m: any): string => {
      if (typeof m?.focus === 'string' && m.focus) return m.focus
      const v = Number(m?.visual_connection?.score)
      const e = Number(m?.emotional_connection?.score)
      if (!Number.isFinite(v) || !Number.isFinite(e)) return 'unknown'
      if (v >= 0.7 && e >= 0.7) return 'both'
      return v >= e ? 'visual' : 'emotional'
    }
    const textOf = (branch: unknown) => (branch as { text?: unknown })?.text
    // Global caption → assessment index across ALL branches, so each joke is
    // paired with its OWN clarity/recoverability entry even when the three
    // fan-outs aren't index-aligned or a step was re-run out of sync. A miss
    // returns null ("re-run this step") — never a different caption's entry
    // (the old per-branch positional fallback caused mismatches).
    const indexByCaption = (branches: unknown[]): Map<string, unknown> => {
      const m = new Map<string, unknown>()
      for (const b of branches) {
        for (const x of toArr(parseJsonLoose(textOf(b)))) {
          const key = norm((x as { caption?: unknown })?.caption)
          if (key && !m.has(key)) m.set(key, x)
        }
      }
      return m
    }
    const alignByCaption = indexByCaption(aB)
    const clarityByCaption = indexByCaption(cB)
    const recoverByCaption = indexByCaption(rB)

    // The branch bundle accumulated { moment, reactions, captions } along the
    // way; pull the reaction text so a joke can trace back to what emotional
    // reaction produced it (either reaction variant fills its own key).
    const bundleOf = (b: unknown): Record<string, unknown> =>
      (b as { bundle?: Record<string, unknown> })?.bundle ?? {}
    const reactionText = (bd: Record<string, unknown>): string =>
      String(bd?.reactions ?? bd?.reactionsEmoReason ?? '')

    // One joke per caption. Enumerate from the ALIGNMENT branches only — that
    // is the spine carrying each caption together with its moment, reaction
    // and scores. Clarity/recoverability are looked up by caption (above), so
    // they never add or drop jokes if their fan-outs are out of sync. Dedup by
    // caption guards against a branch being run twice.
    const jokes: unknown[] = []
    const seen = new Set<string>()
    for (const branch of aB) {
      const m = momentObj(branch)
      const moment = momentText(m)
      const focus = focusOf(m)
      const reaction = reactionText(bundleOf(branch))
      const aList = toArr(parseJsonLoose(textOf(branch))) as any[] // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const entry of aList) {
        const caption = typeof entry === 'string' ? entry : (entry?.caption ?? '')
        const key = norm(caption)
        if (!key || seen.has(key)) continue
        seen.add(key)
        jokes.push({
          moment,
          focus,
          reaction,
          caption,
          alignment: entry && typeof entry === 'object' ? entry : (alignByCaption.get(key) ?? null),
          reference_clarity: clarityByCaption.get(key) ?? null,
          reference_recoverability: recoverByCaption.get(key) ?? null,
        })
      }
    }
    return jokes
  },
  'ops-v1:1508:rank': (vals) => {
    const jokes = Array.isArray(vals.jokes) ? vals.jokes : parseJsonLoose(vals.jokes)
    if (!Array.isArray(jokes)) return []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    const THRESHOLD = 0.4
    const scored = jokes.map((j) => {
      const focus = j?.focus ?? 'unknown'
      const emo = num(j?.alignment?.emotional_alignment)
      const con = num(j?.alignment?.content_alignment)
      const clarity = num(j?.reference_clarity?.reference_clarity)
      const recover = num(j?.reference_recoverability?.reference_recoverability)
      let focusedAlignment: number | null
      if (focus === 'emotional') focusedAlignment = emo
      else if (focus === 'visual') focusedAlignment = con
      else if (focus === 'both')
        focusedAlignment = emo != null && con != null ? Math.min(emo, con) : (emo ?? con)
      else focusedAlignment = emo != null && con != null ? (emo + con) / 2 : (emo ?? con)
      // Guardrail: only fail on a score that is present and below threshold.
      const fails: string[] = []
      if (clarity != null && clarity < THRESHOLD)
        fails.push(`reference_clarity ${clarity} < ${THRESHOLD}`)
      if (recover != null && recover < THRESHOLD)
        fails.push(`reference_recoverability ${recover} < ${THRESHOLD}`)
      return { j, focus, emo, con, clarity, recover, focusedAlignment, fails }
    })
    const byAlign = (a: (typeof scored)[number], b: (typeof scored)[number]) =>
      (b.focusedAlignment ?? -1) - (a.focusedAlignment ?? -1)
    const passed = scored.filter((s) => s.fails.length === 0).sort(byAlign)
    const failed = scored.filter((s) => s.fails.length > 0).sort(byAlign)
    return [...passed, ...failed].map((s, i) => ({
      rank: s.fails.length === 0 ? i + 1 : null,
      status: s.fails.length === 0 ? 'ranked' : 'filtered out',
      caption: s.j?.caption ?? '',
      focus: s.focus,
      focused_alignment: s.focusedAlignment,
      scores: {
        emotional_alignment: s.emo,
        content_alignment: s.con,
        reference_clarity: s.clarity,
        reference_recoverability: s.recover,
      },
      reason:
        s.fails.length === 0
          ? `focus=${s.focus}; focused alignment=${s.focusedAlignment}`
          : `filtered: ${s.fails.join('; ')}`,
      moment: s.j?.moment ?? '',
      reaction: s.j?.reaction ?? '',
      // Provenance: the per-op assessments each score came from, kept so the
      // UI can trace a score back to the reason (and step) that produced it.
      evidence: {
        alignment: s.j?.alignment ?? null,
        reference_clarity: s.j?.reference_clarity ?? null,
        reference_recoverability: s.j?.reference_recoverability ?? null,
      },
    }))
  },
  'ops-v1:1508:rankAlignOnly': (vals) => {
    const jokes = Array.isArray(vals.jokes) ? vals.jokes : parseJsonLoose(vals.jokes)
    if (!Array.isArray(jokes)) return []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    // Blend a 0..1 factor into the running score via min (guards nulls): the
    // joke must satisfy every present factor, not average its way past one.
    const blendMin = (a: number | null, b: number | null): number | null =>
      b == null ? a : a == null ? b : Math.min(a, b)
    const scored = jokes.map((j) => {
      const focus = j?.focus ?? 'unknown'
      const emo = num(j?.alignment?.emotional_alignment)
      const con = num(j?.alignment?.content_alignment)
      const isMeme = j?.alignment?.is_meme === true
      const meme = num(j?.alignment?.meme_alignment)
      const touch = num(j?.alignment?.touchstone_alignment)
      let base: number | null
      if (focus === 'emotional') base = emo
      else if (focus === 'visual') base = con
      else if (focus === 'both')
        base = emo != null && con != null ? Math.min(emo, con) : (emo ?? con)
      else base = emo != null && con != null ? (emo + con) / 2 : (emo ?? con)
      // The joke must ALSO land the specific touchstone, and (if a meme) fit the
      // template. Blend both in with min so a strong scene score can't rescue a
      // caption that misses the touchstone or ignores the template.
      let focusedAlignment = blendMin(base, touch)
      if (isMeme) focusedAlignment = blendMin(focusedAlignment, meme)
      return { j, focus, emo, con, isMeme, meme, touch, focusedAlignment }
    })
    scored.sort((a, b) => (b.focusedAlignment ?? -1) - (a.focusedAlignment ?? -1))
    return scored.map((s, i) => ({
      rank: i + 1,
      caption: s.j?.caption ?? '',
      focus: s.focus,
      is_meme: s.isMeme,
      focused_alignment: s.focusedAlignment,
      scores: {
        emotional_alignment: s.emo,
        content_alignment: s.con,
        touchstone_alignment: s.touch,
        ...(s.isMeme ? { meme_alignment: s.meme } : {}),
      },
      reason:
        `focus=${s.focus}; blended` +
        (s.touch != null ? ` touchstone=${s.touch}` : '') +
        (s.isMeme && s.meme != null ? ` meme=${s.meme}` : '') +
        ` → ${s.focusedAlignment}`,
      moment: s.j?.moment ?? '',
      reaction: s.j?.reaction ?? '',
      evidence: {
        alignment: s.j?.alignment ?? null,
        reference_clarity: s.j?.reference_clarity ?? null,
        reference_recoverability: s.j?.reference_recoverability ?? null,
      },
    }))
  },
  'ops-v1:1513:rankMemeCaptions': (vals) => {
    const branches = Array.isArray(vals.alignments) ? vals.alignments : []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    const rows = branches.map((b) => {
      const raw = isFanResult(b) ? b.text : typeof b === 'string' ? b : JSON.stringify(b)
      const parsed = parseJsonLoose(raw)
      const o =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (parsed as Record<string, any>)
          : {}
      return { o, score: num(o.meme_format_alignment) }
    })
    rows.sort((a, z) => (z.score ?? -1) - (a.score ?? -1))
    return rows.map((r, i) => ({
      rank: i + 1,
      status: 'ranked',
      caption: r.o.caption ?? '',
      focus: r.o.meme_template ?? 'meme',
      focused_alignment: r.score,
      scores: { meme_format_alignment: r.score },
      reason: r.o.reason ?? '',
      moment: r.o.required_setup ?? '',
      reaction: '',
      // Provenance: the full alignment object so a clicked score can show its
      // reason and jump back to “Check meme format alignment”.
      evidence: { memeAlign: r.o },
    }))
  },
  'ops-v1:1513:filter': (vals) => {
    const arr = parseJsonLoose(vals.relevantMoments)
    if (!Array.isArray(arr)) return []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    return arr.filter((m) => {
      const v = num(m?.visual_connection?.score)
      const e = num(m?.emotional_connection?.score)
      const rel = num(m?.relevance_score)
      // Prefer the two-axis scores when present; otherwise fall back to a
      // single relevance_score (which already is the higher of the two axes).
      const axes = [v, e].filter((n): n is number => n != null)
      const avg = axes.length ? axes.reduce((a, b) => a + b, 0) / axes.length : rel
      const max = axes.length ? Math.max(...axes) : rel
      if (avg == null && max == null) return false
      return (avg ?? 0) >= 0.7 || (max ?? 0) >= 0.7
    })
  },
  'ops-v1:1513:focus': (vals) => {
    const arr = Array.isArray(vals.strongMoments)
      ? vals.strongMoments
      : parseJsonLoose(vals.strongMoments)
    if (!Array.isArray(arr)) return []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    const HIGH = 0.7
    return arr.map((m) => {
      const v = num(m?.visual_connection?.score)
      const e = num(m?.emotional_connection?.score)
      let focus: string
      let basis: string
      if (v == null || e == null) {
        focus = 'both'
        basis = 'only a single score available'
      } else if (v >= HIGH && e >= HIGH) {
        focus = 'both'
        basis = `both strong (visual ${v}, emotional ${e})`
      } else if (v >= e) {
        focus = 'visual'
        basis = `visual ${v} ≥ emotional ${e}`
      } else {
        focus = 'emotional'
        basis = `emotional ${e} > visual ${v}`
      }
      return { ...m, focus, focus_basis: basis }
    })
  },
  'ops-v1:1513:extract': (vals) => {
    const branches = vals.captions
    if (!Array.isArray(branches)) return []
    return branches.map((b) => {
      const src = isFanResult(b) ? b.text : b
      const parsed = parseJsonLoose(src)
      const caps = Array.isArray(parsed)
        ? parsed
            .map((c) => (typeof c === 'string' ? c : c?.caption))
            .filter((c): c is string => typeof c === 'string' && c.length > 0)
        : []
      const cleanText = JSON.stringify(caps, null, 2)
      const base = isFanResult(b) ? b : { label: '', item: b, text: '', bundle: {} }
      return {
        ...base,
        text: cleanText,
        bundle: { ...(base.bundle ?? {}), captions: cleanText },
      }
    })
  },
  'ops-v1:1513:collect': (vals) => {
    const toArr = (x: unknown): unknown[] => (Array.isArray(x) ? x : [])
    const aB = toArr(vals.alignment)
    const cB = toArr(vals.clarity)
    const rB = toArr(vals.recoverability)
    const norm = (s: unknown) =>
      String(s ?? '')
        .toLowerCase()
        .replace(/[‘’‚‛`´]/g, "'")
        .replace(/[“”„]/g, '"')
        .replace(/\s+/g, ' ')
        .trim()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const momentObj = (branch: unknown): any => {
      const b = branch as { item?: unknown; bundle?: { moment?: unknown } }
      return b?.item ?? b?.bundle?.moment ?? null
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const momentText = (m: any): string => {
      const orig = m?.item ?? m
      if (typeof orig === 'string') return orig
      return String(orig?.context ?? orig?.content ?? JSON.stringify(orig ?? ''))
    }
    // Focus from the moment's own field, or derived from its scores when the
    // field is missing (e.g. branches generated before Decide focus existed).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const focusOf = (m: any): string => {
      if (typeof m?.focus === 'string' && m.focus) return m.focus
      const v = Number(m?.visual_connection?.score)
      const e = Number(m?.emotional_connection?.score)
      if (!Number.isFinite(v) || !Number.isFinite(e)) return 'unknown'
      if (v >= 0.7 && e >= 0.7) return 'both'
      return v >= e ? 'visual' : 'emotional'
    }
    const textOf = (branch: unknown) => (branch as { text?: unknown })?.text
    // Global caption → assessment index across ALL branches, so each joke is
    // paired with its OWN clarity/recoverability entry even when the three
    // fan-outs aren't index-aligned or a step was re-run out of sync. A miss
    // returns null ("re-run this step") — never a different caption's entry
    // (the old per-branch positional fallback caused mismatches).
    const indexByCaption = (branches: unknown[]): Map<string, unknown> => {
      const m = new Map<string, unknown>()
      for (const b of branches) {
        for (const x of toArr(parseJsonLoose(textOf(b)))) {
          const key = norm((x as { caption?: unknown })?.caption)
          if (key && !m.has(key)) m.set(key, x)
        }
      }
      return m
    }
    const alignByCaption = indexByCaption(aB)
    const clarityByCaption = indexByCaption(cB)
    const recoverByCaption = indexByCaption(rB)

    // The branch bundle accumulated { moment, reactions, captions } along the
    // way; pull the reaction text so a joke can trace back to what emotional
    // reaction produced it (either reaction variant fills its own key).
    const bundleOf = (b: unknown): Record<string, unknown> =>
      (b as { bundle?: Record<string, unknown> })?.bundle ?? {}
    const reactionText = (bd: Record<string, unknown>): string =>
      String(bd?.reactions ?? bd?.reactionsEmoReason ?? '')

    // One joke per caption. Enumerate from the ALIGNMENT branches only — that
    // is the spine carrying each caption together with its moment, reaction
    // and scores. Clarity/recoverability are looked up by caption (above), so
    // they never add or drop jokes if their fan-outs are out of sync. Dedup by
    // caption guards against a branch being run twice.
    const jokes: unknown[] = []
    const seen = new Set<string>()
    for (const branch of aB) {
      const m = momentObj(branch)
      const moment = momentText(m)
      const focus = focusOf(m)
      const reaction = reactionText(bundleOf(branch))
      const aList = toArr(parseJsonLoose(textOf(branch))) as any[] // eslint-disable-line @typescript-eslint/no-explicit-any
      for (const entry of aList) {
        const caption = typeof entry === 'string' ? entry : (entry?.caption ?? '')
        const key = norm(caption)
        if (!key || seen.has(key)) continue
        seen.add(key)
        jokes.push({
          moment,
          focus,
          reaction,
          caption,
          alignment: entry && typeof entry === 'object' ? entry : (alignByCaption.get(key) ?? null),
          reference_clarity: clarityByCaption.get(key) ?? null,
          reference_recoverability: recoverByCaption.get(key) ?? null,
        })
      }
    }
    return jokes
  },
  'ops-v1:1513:rank': (vals) => {
    const jokes = Array.isArray(vals.jokes) ? vals.jokes : parseJsonLoose(vals.jokes)
    if (!Array.isArray(jokes)) return []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    const THRESHOLD = 0.4
    const scored = jokes.map((j) => {
      const focus = j?.focus ?? 'unknown'
      const emo = num(j?.alignment?.emotional_alignment)
      const con = num(j?.alignment?.content_alignment)
      const clarity = num(j?.reference_clarity?.reference_clarity)
      const recover = num(j?.reference_recoverability?.reference_recoverability)
      let focusedAlignment: number | null
      if (focus === 'emotional') focusedAlignment = emo
      else if (focus === 'visual') focusedAlignment = con
      else if (focus === 'both')
        focusedAlignment = emo != null && con != null ? Math.min(emo, con) : (emo ?? con)
      else focusedAlignment = emo != null && con != null ? (emo + con) / 2 : (emo ?? con)
      // Guardrail: only fail on a score that is present and below threshold.
      const fails: string[] = []
      if (clarity != null && clarity < THRESHOLD)
        fails.push(`reference_clarity ${clarity} < ${THRESHOLD}`)
      if (recover != null && recover < THRESHOLD)
        fails.push(`reference_recoverability ${recover} < ${THRESHOLD}`)
      return { j, focus, emo, con, clarity, recover, focusedAlignment, fails }
    })
    const byAlign = (a: (typeof scored)[number], b: (typeof scored)[number]) =>
      (b.focusedAlignment ?? -1) - (a.focusedAlignment ?? -1)
    const passed = scored.filter((s) => s.fails.length === 0).sort(byAlign)
    const failed = scored.filter((s) => s.fails.length > 0).sort(byAlign)
    return [...passed, ...failed].map((s, i) => ({
      rank: s.fails.length === 0 ? i + 1 : null,
      status: s.fails.length === 0 ? 'ranked' : 'filtered out',
      caption: s.j?.caption ?? '',
      focus: s.focus,
      focused_alignment: s.focusedAlignment,
      scores: {
        emotional_alignment: s.emo,
        content_alignment: s.con,
        reference_clarity: s.clarity,
        reference_recoverability: s.recover,
      },
      reason:
        s.fails.length === 0
          ? `focus=${s.focus}; focused alignment=${s.focusedAlignment}`
          : `filtered: ${s.fails.join('; ')}`,
      moment: s.j?.moment ?? '',
      reaction: s.j?.reaction ?? '',
      // Provenance: the per-op assessments each score came from, kept so the
      // UI can trace a score back to the reason (and step) that produced it.
      evidence: {
        alignment: s.j?.alignment ?? null,
        reference_clarity: s.j?.reference_clarity ?? null,
        reference_recoverability: s.j?.reference_recoverability ?? null,
      },
    }))
  },
  'ops-v1:1513:rankAlignOnly': (vals) => {
    const jokes = Array.isArray(vals.jokes) ? vals.jokes : parseJsonLoose(vals.jokes)
    if (!Array.isArray(jokes)) return []
    const num = (x: unknown): number | null => {
      const n = Number(x)
      return Number.isFinite(n) ? n : null
    }
    // Blend a 0..1 factor into the running score via min (guards nulls): the
    // joke must satisfy every present factor, not average its way past one.
    const blendMin = (a: number | null, b: number | null): number | null =>
      b == null ? a : a == null ? b : Math.min(a, b)
    const scored = jokes.map((j) => {
      const focus = j?.focus ?? 'unknown'
      const emo = num(j?.alignment?.emotional_alignment)
      const con = num(j?.alignment?.content_alignment)
      const isMeme = j?.alignment?.is_meme === true
      const meme = num(j?.alignment?.meme_alignment)
      const touch = num(j?.alignment?.touchstone_alignment)
      let base: number | null
      if (focus === 'emotional') base = emo
      else if (focus === 'visual') base = con
      else if (focus === 'both')
        base = emo != null && con != null ? Math.min(emo, con) : (emo ?? con)
      else base = emo != null && con != null ? (emo + con) / 2 : (emo ?? con)
      // The joke must ALSO land the specific touchstone, and (if a meme) fit the
      // template. Blend both in with min so a strong scene score can't rescue a
      // caption that misses the touchstone or ignores the template.
      let focusedAlignment = blendMin(base, touch)
      if (isMeme) focusedAlignment = blendMin(focusedAlignment, meme)
      return { j, focus, emo, con, isMeme, meme, touch, focusedAlignment }
    })
    scored.sort((a, b) => (b.focusedAlignment ?? -1) - (a.focusedAlignment ?? -1))
    return scored.map((s, i) => ({
      rank: i + 1,
      caption: s.j?.caption ?? '',
      focus: s.focus,
      is_meme: s.isMeme,
      focused_alignment: s.focusedAlignment,
      scores: {
        emotional_alignment: s.emo,
        content_alignment: s.con,
        touchstone_alignment: s.touch,
        ...(s.isMeme ? { meme_alignment: s.meme } : {}),
      },
      reason:
        `focus=${s.focus}; blended` +
        (s.touch != null ? ` touchstone=${s.touch}` : '') +
        (s.isMeme && s.meme != null ? ` meme=${s.meme}` : '') +
        ` → ${s.focusedAlignment}`,
      moment: s.j?.moment ?? '',
      reaction: s.j?.reaction ?? '',
      evidence: {
        alignment: s.j?.alignment ?? null,
        reference_clarity: s.j?.reference_clarity ?? null,
        reference_recoverability: s.j?.reference_recoverability ?? null,
      },
    }))
  },
}
