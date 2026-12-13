import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockReadBody = jest.fn()
const mockUuidv4 = jest.fn()
const mockGeneratePresignedUrl = jest.fn()
const mockGenerateCdnUrlForPresignedUrl = jest.fn()
const mockGenerateS3FileKey = jest.fn()
const mockAuthenticateRequest = jest.fn()
const mockRequireScope = jest.fn()
const mockFindDuplicate = jest.fn()
const requestContext = { type: 'user', userId: 'user-1', supabase: {} }
jest.mock('~/utils/request-db-context', () => ({ createRequestDbContext: () => requestContext }))
jest.mock('~/utils/image-content-hash', () => ({
  ...jest.requireActual<typeof import('~/utils/image-content-hash')>('~/utils/image-content-hash'),
  findImageContentDuplicate: (...args: unknown[]) => mockFindDuplicate(...args),
}))
const mockCreateError = jest.fn(
  (input: { statusCode?: number; statusMessage?: string; message?: string; data?: unknown }) =>
    Object.assign(new Error(input.message ?? input.statusMessage ?? 'Error'), input)
)

jest.mock('uuid', () => ({
  v4: mockUuidv4,
}))

jest.mock('h3', () => ({
  createError: (...args: Parameters<typeof mockCreateError>) => mockCreateError(...args),
}))

jest.mock('~/utils/generate-presigned-url', () => ({
  generatePresignedUrl: (...args: unknown[]) => mockGeneratePresignedUrl(...args),
}))

jest.mock('~/utils/generate-cdn-url-for-presigned-url', () => ({
  generateCdnUrlForPresignedUrl: (...args: unknown[]) => mockGenerateCdnUrlForPresignedUrl(...args),
}))

jest.mock('~/utils/generate-s3-file-key', () => ({
  generateS3FileKey: (...args: unknown[]) => mockGenerateS3FileKey(...args),
}))

jest.mock('~/utils/authenticate-request', () => ({
  authenticateRequest: (...args: unknown[]) => mockAuthenticateRequest(...args),
  requireScope: (...args: unknown[]) => mockRequireScope(...args),
}))

;(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
  handler: unknown
) => handler
;(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody

async function loadHandler() {
  const { default: handler } = await import('./generate-presigned-url.post')
  return handler as (event: unknown) => Promise<unknown>
}

describe('generate-presigned-url route', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockUuidv4.mockReturnValue('image-123')
    mockReadBody.mockResolvedValue({ contentType: 'image/png' })
    mockGenerateS3FileKey.mockReturnValue('actor/image-123.png')
    mockGenerateCdnUrlForPresignedUrl.mockReturnValue('https://cdn.example/actor/image-123.png')
    mockGeneratePresignedUrl.mockResolvedValue('https://s3.example/upload')
    mockFindDuplicate.mockResolvedValue(null)
  })

  it('uses the authenticated user id as the S3 key prefix for user requests', async () => {
    const event = {}
    mockAuthenticateRequest.mockResolvedValue({
      type: 'user',
      userId: 'user-1',
      token: 'user-jwt',
    })

    const handler = await loadHandler()
    await expect(handler(event)).resolves.toEqual({
      presignedUrl: 'https://s3.example/upload',
      cdnUrl: 'https://cdn.example/actor/image-123.png',
    })

    expect(mockAuthenticateRequest).toHaveBeenCalledWith(event)
    expect(mockRequireScope).toHaveBeenCalledWith(
      { type: 'user', userId: 'user-1', token: 'user-jwt' },
      'images:write'
    )
    expect(mockGenerateS3FileKey).toHaveBeenCalledWith('image-123', 'image/png', 'user-1')
  })

  it('uses the machine client_id as the S3 key prefix for machine requests', async () => {
    mockAuthenticateRequest.mockResolvedValue({
      type: 'machine',
      authClientRowId: 42,
      clientId: 'ncl_machine',
      token: 'machine-jwt',
      scopes: ['images:write'],
    })

    const handler = await loadHandler()
    await expect(handler({})).resolves.toEqual({
      presignedUrl: 'https://s3.example/upload',
      cdnUrl: 'https://cdn.example/actor/image-123.png',
    })

    expect(mockRequireScope).toHaveBeenCalledWith(
      {
        type: 'machine',
        authClientRowId: 42,
        clientId: 'ncl_machine',
        token: 'machine-jwt',
        scopes: ['images:write'],
      },
      'images:write'
    )
    expect(mockGenerateS3FileKey).toHaveBeenCalledWith('image-123', 'image/png', 'ncl_machine')
  })

  it('returns a bad request for unsupported content types', async () => {
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    mockAuthenticateRequest.mockResolvedValue({
      type: 'machine',
      authClientRowId: 42,
      clientId: 'ncl_machine',
      token: 'machine-jwt',
      scopes: ['images:write'],
    })
    mockReadBody.mockResolvedValue({ contentType: 'application/json' })

    const handler = await loadHandler()
    await expect(handler({})).rejects.toMatchObject({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Invalid Content-Type',
    })
    expect(mockGenerateS3FileKey).not.toHaveBeenCalled()
    consoleError.mockRestore()
  })

  it('returns an authorized duplicate before generating any S3 upload URL', async () => {
    mockAuthenticateRequest.mockResolvedValue({ type: 'user', userId: 'user-1', token: 'user-jwt' })
    mockReadBody.mockResolvedValue({
      contentType: 'image/jpeg',
      sha256: 'A'.repeat(64),
      isCommonUse: true,
    })
    const image = { id: 'existing', url: 'https://images.almostcrackd.ai/existing.jpg' }
    mockFindDuplicate.mockResolvedValue(image)
    expect(await (await loadHandler())({})).toEqual({ image, reused: true })
    expect(mockFindDuplicate).toHaveBeenCalledWith(requestContext, 'a'.repeat(64), true)
    expect(mockGeneratePresignedUrl).not.toHaveBeenCalled()
    expect(mockGenerateS3FileKey).not.toHaveBeenCalled()
  })
  it('preserves the upload path when the hash has no accessible match', async () => {
    mockAuthenticateRequest.mockResolvedValue({ type: 'user', userId: 'user-1', token: 'user-jwt' })
    mockReadBody.mockResolvedValue({
      contentType: 'image/png',
      sha256: 'a'.repeat(64),
      isCommonUse: false,
    })
    expect(await (await loadHandler())({})).toMatchObject({
      presignedUrl: 'https://s3.example/upload',
    })
    expect(mockFindDuplicate).toHaveBeenCalledWith(requestContext, 'a'.repeat(64), false)
  })
  it('rejects a malformed client hash without generating an upload URL', async () => {
    const errorLog = jest.spyOn(console, 'error').mockImplementation(() => undefined)
    mockAuthenticateRequest.mockResolvedValue({ type: 'user', userId: 'user-1', token: 'user-jwt' })
    mockReadBody.mockResolvedValue({ contentType: 'image/jpeg', sha256: 'fake' })
    await expect((await loadHandler())({})).rejects.toMatchObject({ statusCode: 400 })
    expect(mockFindDuplicate).not.toHaveBeenCalled()
    expect(mockGeneratePresignedUrl).not.toHaveBeenCalled()
    errorLog.mockRestore()
  })
})
