import { advanceMatrixPlan, addMatrixCompletion } from './matrix-engine'
import { normalizeMatrixRequest, summarizeMatrixTasks } from './matrix-jobs'
import { classifyMatrixError } from '../workers/matrix-jobs'
import type { MatrixPlan, MatrixState, RunStepInput, RunStepResult } from '../types/matrix-jobs'
const input: RunStepInput = {
  imageId: null,
  systemPrompt: 'system',
  userPrompt: '${named}',
  providerModelId: 'gpt-test',
  temperature: null,
  includeImage: false,
  isTemperatureSupported: false,
  priorOutputs: {},
}
const empty = (): MatrixState => ({ cursor: 0, values: {}, records: [], failures: {} })
jest.mock('./matrix-job-dispatch', () => ({ tryDispatchMatrixJobs: jest.fn() }))
describe('durable Matrix execution', () => {
  it('runs one model call per turn and resumes dependencies from checkpoints', async () => {
    const plan: MatrixPlan = {
      key: 'chain',
      nodes: [
        { key: 'a', input },
        { key: 'b', input, bindings: { named: { node: 'a' } } },
      ],
    }
    const call = jest.fn(async (_input: RunStepInput) => ({ ok: true, text: 'answer' }))
    const first = await advanceMatrixPlan(plan, empty(), call)
    expect(first.cursor).toBe(1)
    expect(call).toHaveBeenCalledTimes(1)
    const second = await advanceMatrixPlan(plan, first, call)
    expect(second.cursor).toBe(2)
    expect(call.mock.calls[1][0].priorOutputs.named).toBe('answer')
    expect(first.values).toEqual({ a: 'answer' })
  })
  it('preserves fan-out order and bundles across separate worker invocations', async () => {
    const plan: MatrixPlan = {
      key: 'fan',
      seeds: {},
      nodes: [
        {
          key: 'fan',
          input,
          fanOutOver: 'items',
          outputName: 'reaction',
          constants: { items: [{ context: 'one' }, { context: 'two' }] },
        },
      ],
    }
    const one = await advanceMatrixPlan(plan, empty(), async () => ({ ok: true, text: 'first' }))
    expect(one.cursor).toBe(0)
    expect(one.branches).toHaveLength(1)
    const two = await advanceMatrixPlan(plan, one, async () => ({ ok: true, text: 'second' }))
    expect(two.cursor).toBe(1)
    expect((two.values.fan as any[]).map((row) => row.text)).toEqual(['first', 'second'])
    expect((two.values.fan as any[])[0].bundle).toEqual({
      moment: { context: 'one' },
      reaction: 'first',
    })
  })
  it('skips failed dependencies and keeps independent steps running', async () => {
    const plan: MatrixPlan = {
      key: 'partial',
      nodes: [
        { key: 'a', input },
        { key: 'b', input, bindings: { named: { node: 'a' } } },
        { key: 'c', input },
      ],
    }
    const first = await advanceMatrixPlan(plan, empty(), async () => ({
      ok: false,
      error: 'refused',
    }))
    const call = jest.fn(async () => ({ ok: true, text: 'independent' }))
    const next = await advanceMatrixPlan(plan, first, call)
    expect(next.failures.b).toContain('Dependency a failed')
    expect(next.values.c).toBe('independent')
    expect(call).toHaveBeenCalledTimes(1)
  })
  it('fills premise-execution JSON fields on the worker and rejects invalid JSON', async () => {
    const plan: MatrixPlan = {
      key: 'premises',
      nodes: [
        { key: 'discover', input },
        {
          key: 'execute',
          input: { ...input, userPrompt: '{{EVENT_ANALYSIS}} / {{SELECTED_PREMISES}}' },
          templateBindings: {
            EVENT_ANALYSIS: {
              node: 'discover',
              path: ['event_analysis'],
              json: true,
              fallback: null,
            },
            SELECTED_PREMISES: {
              node: 'discover',
              path: ['selected_premises'],
              json: true,
              fallback: [],
            },
          },
        },
      ],
    }
    const first = await advanceMatrixPlan(plan, empty(), async () => ({
      ok: true,
      text: '```json\n{"event_analysis":{"a":1},"selected_premises":["x"]}\n```',
    }))
    const call = jest.fn(async (_input: RunStepInput) => ({ ok: true, text: 'jokes' }))
    await advanceMatrixPlan(plan, first, call)
    expect(call.mock.calls[0][0].userPrompt).toContain('"a": 1')
    expect(call.mock.calls[0][0].userPrompt).toContain('"x"')
    first.values.discover = 'not json'
    expect((await advanceMatrixPlan(plan, first, call)).failures.execute).toBe(
      'Step returned invalid JSON'
    )
  })
  it('accepts only versioned transforms, unique keys, and available dependencies', () => {
    const request = {
      version: 1,
      label: 'test',
      sourcePath: '/',
      plans: [{ key: 'one', nodes: [{ key: 'a', transform: 'eval', constants: { code: 'bad' } }] }],
    }
    expect(() => normalizeMatrixRequest(request)).toThrow('Unknown execution handler')
    request.plans[0].nodes = [{ key: 'a', input, bindings: { x: { node: 'future' } } }] as any
    expect(() => normalizeMatrixRequest(request)).toThrow('Missing or forward dependency')
  })
  it('replays reverse selection, dynamic captions, and ranking without repeating calls', async () => {
    const step = (n: number) => ({
      id: n,
      orderBy: n,
      description: `R${n}`,
      systemPrompt: 'system',
      userPrompt: 'prompt',
      providerModelId: 'gpt-test',
      temperature: null,
      isTemperatureSupported: false,
      includeImage: false,
      isHidden: false,
    })
    const id = '00000000-0000-4000-8000-000000000003'
    const workflow = {
      moment: 'event',
      start: 1,
      analysis: '',
      lenses: '',
      picks: [],
      jokesByKey: {},
      focusEntity: '',
      r1Step: step(1),
      middleSteps: [],
      r2Step: step(2),
      r3Step: step(3),
      r4Step: step(4),
      activePreSteps: [],
      catalog: [
        {
          key: 'img1',
          image: {
            id,
            url: 'https://example.test/a',
            additionalContext: null,
            celebrityRecognition: null,
          },
          card: {},
        },
      ],
      profiles: { [id]: { stepOutputs: {} } },
      anyImageId: id,
      topN: 1,
    }
    const plan: MatrixPlan = {
      key: 'reverse',
      nodes: [{ key: 'reverse', transform: 'reverse-v1', constants: { workflow } }],
    }
    expect(() =>
      normalizeMatrixRequest({ version: 1, label: 'Reverse', sourcePath: '/', plans: [plan] })
    ).not.toThrow()
    const outputs = [
      'analysis',
      '{"selected_images":[{"image_key":"img1"}]}',
      '{"captions":[{"caption":"the joke"}]}',
      '[{"image_key":"img1","caption":"the joke"}]',
    ]
    const call = jest.fn(
      async (_input: RunStepInput): Promise<RunStepResult> => ({ ok: true, text: outputs.shift() })
    )
    let state = empty()
    for (let i = 0; i < 5; i++) state = await advanceMatrixPlan(plan, state, call)
    expect(call).toHaveBeenCalledTimes(4)
    expect(state.cursor).toBe(1)
    expect(state.values.results).toEqual([{ image_key: 'img1', caption: 'the joke' }])
  })
  it('keeps reasoning token deadlines retryable and permanent provider errors terminal', () => {
    expect(classifyMatrixError({ name: 'TimeoutError' }).retryable).toBe(true)
    expect(classifyMatrixError({ statusCode: 429 }).retryable).toBe(true)
    expect(classifyMatrixError({ statusCode: 400, message: 'secret prompt' })).toEqual({
      retryable: false,
      message: 'Model step failed (upstream status 400)',
    })
  })
  it('reports partial completion while retaining successes', () => {
    const task = {
      id: 'one',
      key: 'one',
      attempts: 0,
      error: null,
      completedSteps: 1,
      totalSteps: 1,
    }
    expect(
      summarizeMatrixTasks([
        { ...task, status: 'completed' },
        { ...task, status: 'failed' },
      ]).status
    ).toBe('partially_completed')
  })
  it('parses fenced search cards before transactional profile writes', () => {
    const plan: MatrixPlan = {
      key: 'profile',
      nodes: [{ key: 'a', input }],
      saveProfile: { flavorId: 1, promptHash: 'hash', lastNode: 'a' },
    }
    const state = { ...empty(), cursor: 1, values: { a: '```json\n{"card":"ok"}\n```' } }
    expect(addMatrixCompletion(plan, state, 'user', '').completion?.profileCard).toEqual({
      card: 'ok',
    })
  })
})
