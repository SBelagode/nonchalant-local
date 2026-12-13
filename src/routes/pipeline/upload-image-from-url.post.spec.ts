import { beforeEach, describe, expect, it, jest } from '@jest/globals'

const mockReadBody = jest.fn()
const mockInsertImage = jest.fn()
const mockFetchImageContents = jest.fn()
const mockUploadImageToS3 = jest.fn()
const mockAuthenticateRequest = jest.fn()
const mockRequireScope = jest.fn()
const mockCreateRequestDbContext = jest.fn()
const mockResizeImage = jest.fn()
const mockConvertHeifToJpegBuffer = jest.fn()
const mockUuidv4 = jest.fn()
const mockSharp = jest.fn()
const mockHashRpc = jest.fn()
jest.mock('~/utils/caption-job-db', () => ({ createCaptionJobDb: () => ({ rpc: mockHashRpc }) }))

jest.mock('uuid', () => ({
  v4: mockUuidv4,
}))

jest.mock('sharp', () => ({
  __esModule: true,
  default: mockSharp,
}))

jest.mock('~/utils/fetch-image-contents', () => ({
  fetchImageContents: mockFetchImageContents,
}))

jest.mock('~/utils/upload-image-to-s3', () => ({
  uploadImageToS3: mockUploadImageToS3,
}))

jest.mock('~/utils/authenticate-request', () => ({
  authenticateRequest: (...args: unknown[]) => mockAuthenticateRequest(...args),
  requireScope: (...args: unknown[]) => mockRequireScope(...args),
}))

jest.mock('~/utils/request-db-context', () => ({
  createRequestDbContext: (...args: unknown[]) => mockCreateRequestDbContext(...args),
}))

jest.mock('~/utils/insert-image', () => ({
  insertImageForContext: (...args: unknown[]) => mockInsertImage(...args),
}))

jest.mock('~/utils/resize-image', () => ({
  resizeImage: mockResizeImage,
}))

jest.mock('~/utils/convert-heif-to-jpeg-buffer', () => ({
  convertHeifToJpegBuffer: mockConvertHeifToJpegBuffer,
}))
;(globalThis as unknown as { defineEventHandler: unknown }).defineEventHandler = (
  handler: unknown
) => handler
;(globalThis as unknown as { readBody: unknown }).readBody = mockReadBody

describe('upload-image-from-url route', () => {
  beforeEach(() => {
    jest.resetAllMocks()
    process.env.BASE_DOMAIN = 'almostcrackd.ai'
    mockHashRpc.mockImplementation(async (name: string) => ({
      data:
        name === 'claim_image_content_upload'
          ? { status: 'claimed', asset: { id: 'asset-123', lease_token: 'lease' } }
          : name === 'finish_image_content_upload'
            ? true
            : null,
      error: null,
    }))
  })

  it('converts HEIF before sharp processing and uploads JPEG variants', async () => {
    const sourceBuffer = Buffer.from('heif-source')
    const sourceArrayBuffer = sourceBuffer.buffer.slice(
      sourceBuffer.byteOffset,
      sourceBuffer.byteOffset + sourceBuffer.byteLength
    )
    const convertedJpegBuffer = Buffer.from('converted-jpeg')
    const sanitizedBuffer = Buffer.from('sanitized-original')
    const resizedBuffer = Buffer.from('resized-thumbnail')

    mockUuidv4.mockReturnValue('image-123')
    mockReadBody.mockResolvedValue({
      imageUrl: 'https://example.com/photo.heif',
      isCommonUse: true,
    })
    mockFetchImageContents.mockResolvedValue({
      contentType: 'image/heif; charset=binary',
      buffer: sourceArrayBuffer,
    })
    const principal = { type: 'user', userId: 'user-1', token: 'jwt-token' }
    const context = { ...principal, supabase: { from: jest.fn() } }
    mockAuthenticateRequest.mockResolvedValue(principal)
    mockCreateRequestDbContext.mockReturnValue(context)
    mockConvertHeifToJpegBuffer.mockResolvedValue(convertedJpegBuffer)
    mockResizeImage.mockResolvedValue(resizedBuffer)
    mockUploadImageToS3.mockResolvedValue(undefined)
    mockInsertImage.mockResolvedValue({
      id: 'db-image-99',
      url: 'https://images.almostcrackd.ai/sha256/asset-123.jpg',
    })
    mockSharp.mockReturnValue({
      rotate: () => ({
        toBuffer: () => Promise.resolve(sanitizedBuffer),
      }),
    })

    const { default: handler } = await import('./upload-image-from-url.post')

    const event = {
      headers: new Headers({ Authorization: 'Bearer user-token' }),
    } as unknown as Parameters<typeof handler>[0]
    const result = await handler(event)

    expect(mockAuthenticateRequest).toHaveBeenCalledWith(event)
    expect(mockRequireScope).toHaveBeenCalledWith(
      { type: 'user', userId: 'user-1', token: 'jwt-token' },
      'images:write'
    )
    expect(mockConvertHeifToJpegBuffer).toHaveBeenCalledTimes(1)
    expect(mockConvertHeifToJpegBuffer).toHaveBeenCalledWith(sourceBuffer)
    expect(mockSharp).toHaveBeenCalledWith(convertedJpegBuffer)

    expect(mockResizeImage).toHaveBeenCalledTimes(10)
    for (const call of mockResizeImage.mock.calls) {
      expect(call[0]).toEqual(convertedJpegBuffer)
      expect(call[2]).toBe('image/jpeg')
    }

    expect(mockUploadImageToS3).toHaveBeenCalledTimes(11)
    for (const call of mockUploadImageToS3.mock.calls) {
      expect(call[1]).toBe('image/jpeg')
    }
    expect(mockUploadImageToS3.mock.calls[0][0]).toBe('sha256/asset-123.jpg')
    expect(mockUploadImageToS3.mock.calls[0][2]).toEqual(sanitizedBuffer)
    expect(mockUploadImageToS3.mock.calls[1][0]).toBe('sha256/asset-123-320.jpg')
    expect(mockUploadImageToS3.mock.calls[10][0]).toBe('sha256/asset-123-3840.jpg')

    expect(mockInsertImage).toHaveBeenCalledWith(context, 'image-123', 'sha256/asset-123.jpg', true)
    expect(result).toEqual({
      imageId: 'db-image-99',
      imageUrl: 'https://images.almostcrackd.ai/sha256/asset-123.jpg',
      now: expect.any(Number),
      reused: false,
      created: true,
    })
  })

  it('preserves gif originals by sanitizing them in animated mode', async () => {
    const sourceBuffer = Buffer.from('gif-source')
    const sourceArrayBuffer = sourceBuffer.buffer.slice(
      sourceBuffer.byteOffset,
      sourceBuffer.byteOffset + sourceBuffer.byteLength
    )
    const sanitizedGifBuffer = Buffer.from('sanitized-gif')
    const resizedGifBuffer = Buffer.from('resized-gif')
    const mockGif = jest.fn().mockReturnValue({
      toBuffer: () => Promise.resolve(sanitizedGifBuffer),
    })
    const mockRotate = jest.fn()

    mockUuidv4.mockReturnValue('image-456')
    mockReadBody.mockResolvedValue({
      imageUrl: 'https://example.com/animated.gif',
      isCommonUse: false,
    })
    mockFetchImageContents.mockResolvedValue({
      contentType: 'image/gif',
      buffer: sourceArrayBuffer,
    })
    const principal = {
      type: 'machine',
      authClientRowId: 42,
      clientId: 'ncl_machine',
      token: 'machine-jwt',
      scopes: ['images:write'],
    }
    const context = { ...principal, supabase: { from: jest.fn() } }
    mockAuthenticateRequest.mockResolvedValue(principal)
    mockCreateRequestDbContext.mockReturnValue(context)
    mockResizeImage.mockResolvedValue(resizedGifBuffer)
    mockUploadImageToS3.mockResolvedValue(undefined)
    mockInsertImage.mockResolvedValue({
      id: 'db-image-gif',
      url: 'https://images.almostcrackd.ai/sha256/asset-123.gif',
    })
    mockSharp.mockReturnValue({
      gif: mockGif,
      rotate: mockRotate,
    })

    const { default: handler } = await import('./upload-image-from-url.post')

    const result = await handler({
      headers: new Headers({ Authorization: 'Bearer user-token' }),
    } as unknown as Parameters<typeof handler>[0])

    expect(mockConvertHeifToJpegBuffer).not.toHaveBeenCalled()
    expect(mockSharp).toHaveBeenCalledWith(sourceBuffer, { animated: true })
    expect(mockGif).toHaveBeenCalledTimes(1)
    expect(mockRotate).not.toHaveBeenCalled()

    expect(mockResizeImage).toHaveBeenCalledTimes(10)
    for (const call of mockResizeImage.mock.calls) {
      expect(call[0]).toEqual(sourceBuffer)
      expect(call[2]).toBe('image/gif')
    }

    expect(mockUploadImageToS3).toHaveBeenCalledTimes(11)
    for (const call of mockUploadImageToS3.mock.calls) {
      expect(call[1]).toBe('image/gif')
    }
    expect(mockRequireScope).toHaveBeenCalledWith(principal, 'images:write')
    expect(mockUploadImageToS3.mock.calls[0][0]).toBe('sha256/asset-123.gif')
    expect(mockUploadImageToS3.mock.calls[0][2]).toEqual(sanitizedGifBuffer)
    expect(mockUploadImageToS3.mock.calls[1][0]).toBe('sha256/asset-123-320.gif')
    expect(mockUploadImageToS3.mock.calls[10][0]).toBe('sha256/asset-123-3840.gif')

    expect(mockInsertImage).toHaveBeenCalledWith(
      context,
      'image-456',
      'sha256/asset-123.gif',
      false
    )
    expect(result).toEqual({
      imageId: 'db-image-gif',
      imageUrl: 'https://images.almostcrackd.ai/sha256/asset-123.gif',
      now: expect.any(Number),
      reused: false,
      created: true,
    })
  })
})
