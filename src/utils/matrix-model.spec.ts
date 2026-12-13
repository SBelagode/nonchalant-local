import { EventEmitter } from 'node:events'
import { request } from 'node:https'
import { runMatrixModel, type MatrixContext } from './matrix-model'
import type { RunStepInput } from '../types/matrix-jobs'
jest.mock('node:https', () => ({ request: jest.fn() }))
const context: MatrixContext = { images: {}, terms: [], captionExamples: [], communityContexts: [] }
const input: RunStepInput = {
  imageId: null,
  systemPrompt: 'system',
  userPrompt: 'prompt',
  providerModelId: 'gpt-5-test',
  temperature: null,
  includeImage: false,
  isTemperatureSupported: false,
  priorOutputs: {},
  reasoningEffort: 'high',
  maxOutputTokens: 24000,
}
let body: any, status: number, response: any
beforeEach(() => {
  process.env.OPENAI_API_KEY = 'test-key'
  status = 200
  response = { choices: [{ message: { content: 'answer' }, finish_reason: 'stop' }] }
  jest.mocked(request).mockImplementation((...args: any[]) => {
    const cb = args[2],
      req = new EventEmitter() as any
    req.end = (text: string) => {
      body = JSON.parse(text)
      const res = new EventEmitter() as any
      res.statusCode = status
      res.setEncoding = () => {}
      cb(res)
      queueMicrotask(() => {
        res.emit('data', JSON.stringify(response))
        res.emit('end')
      })
    }
    return req
  })
})
it('preserves explicit bindings, letter step references, and unknown placeholders', async () => {
  const result = await runMatrixModel(
    {
      ...input,
      userPrompt: '${studentBrainOutput}|${topByVolume}|${step7aOutput}|${step8Output}|${unknown}',
      priorOutputs: {
        studentBrainOutput: 'saved clustering',
        topByVolume: 'off',
        step7aOutput: 'named',
        '7a': 'legacy',
      },
    },
    context,
    AbortSignal.timeout(10000)
  )
  expect(result.resolvedUserPrompt).toBe('saved clustering|off|named||${unknown}')
  expect(body.max_completion_tokens).toBe(24000)
  expect(body.reasoning_effort).toBe('high')
  expect(body).not.toHaveProperty('temperature')
})
it('uses the worker absolute deadline for the provider request', async () => {
  const signal = AbortSignal.timeout(10000)
  await runMatrixModel(input, context, signal)
  expect((jest.mocked(request).mock.calls.at(-1) as any)[1].signal).toBe(signal)
})
it('reports token truncation explicitly', async () => {
  response.choices[0].finish_reason = 'length'
  const result = await runMatrixModel(input, context, AbortSignal.timeout(10000))
  expect(result.ok).toBe(false)
  expect(result.error).toContain('max-token limit')
})
it('leaves HTTP retry decisions to the durable worker', async () => {
  status = 503
  response = { error: { message: 'private details' } }
  await expect(runMatrixModel(input, context, AbortSignal.timeout(10000))).rejects.toMatchObject({
    statusCode: 503,
  })
})
