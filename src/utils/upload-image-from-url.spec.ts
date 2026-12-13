import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import type { RequestDbContext } from './request-db-context'
const rpc = jest.fn<(...args: unknown[]) => Promise<{ data: unknown; error: unknown }>>()
const fetchContents = jest.fn<(...args: unknown[]) => Promise<unknown>>()
const put = jest.fn<(...args: unknown[]) => Promise<unknown>>()
const insert = jest.fn<(...args: unknown[]) => Promise<unknown>>()
const resize = jest.fn<(...args: unknown[]) => Promise<unknown>>()
const processImage = jest.fn()
const readImage = jest.fn<(...args: unknown[]) => Promise<unknown>>()
jest.mock('./caption-job-db', () => ({ createCaptionJobDb: () => ({ rpc }) }))
jest.mock('~/utils/fetch-image-contents', () => ({
  fetchImageContents: (...args: unknown[]) => fetchContents(...args),
}))
jest.mock('~/utils/upload-image-to-s3', () => ({
  uploadImageToS3: (...args: unknown[]) => put(...args),
}))
jest.mock('~/utils/insert-image', () => ({
  insertImageForContext: (...args: unknown[]) => insert(...args),
}))
jest.mock('~/utils/resize-image', () => ({ resizeImage: (...args: unknown[]) => resize(...args) }))
jest.mock('~/utils/convert-heif-to-jpeg-buffer', () => ({
  convertHeifToJpegBuffer: async (value: unknown) => value,
}))
jest.mock('sharp', () => ({
  __esModule: true,
  default: (...args: unknown[]) => processImage(...args),
}))
jest.mock('uuid', () => ({ v4: () => 'new-image' }))
import { storeImageFromUrlForContext, uploadImageFromUrlForContext } from './upload-image-from-url'
import {
  findImageContentDuplicate,
  imageBytesSha256,
  validateImageSha256,
} from './image-content-hash'

const original = Buffer.from('original image bytes')
const sanitized = Buffer.from('sanitized image bytes')
const sourceHash = imageBytesSha256(original)
const storedHash = imageBytesSha256(sanitized)
const asset = {
  id: 'asset',
  source_sha256: sourceHash,
  stored_sha256: storedHash,
  lease_token: 'lease',
  storage_key: 'sha256/asset.jpeg',
}
const context = {
  type: 'user',
  userId: 'user',
  supabase: { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: readImage }) }) }) },
} as unknown as RequestDbContext
const input = { imageUrl: 'https://external.example/image.jpg' }
beforeEach(() => {
  jest.resetAllMocks()
  process.env.BASE_DOMAIN = 'almostcrackd.ai'
  fetchContents.mockResolvedValue({ contentType: 'image/jpeg', buffer: original })
  processImage.mockReturnValue({ rotate: () => ({ toBuffer: async () => sanitized }) })
  resize.mockResolvedValue(Buffer.from('thumbnail'))
  put.mockResolvedValue(undefined)
  insert.mockImplementation(async (_context, id, key) => ({
    id,
    url: `https://images.almostcrackd.ai/${key}`,
  }))
  rpc.mockImplementation(async (name) => ({
    data:
      name === 'claim_image_content_upload'
        ? { status: 'claimed', asset }
        : name === 'finish_image_content_upload'
          ? true
          : null,
    error: null,
  }))
})

describe('verified SHA-256 image uploads', () => {
  it('records incoming and stored hashes after one original and its thumbnails', async () => {
    const result = await storeImageFromUrlForContext(context, { ...input, sha256: sourceHash })
    expect(result.sourceSha256).toBe(sourceHash)
    expect(result.key).toBe('sha256/asset.jpeg')
    expect(put).toHaveBeenCalledTimes(11)
    expect(rpc).toHaveBeenCalledWith('finish_image_content_upload', {
      p_asset_id: 'asset',
      p_lease_token: 'lease',
      p_storage_key: 'sha256/asset.jpeg',
      p_stored_sha256: storedHash,
    })
  })
  it('reuses bytes from another URL, retaining the replacement image ID', async () => {
    rpc.mockResolvedValue({ data: { status: 'ready', asset }, error: null })
    const result = await storeImageFromUrlForContext(context, input, {
      imageId: 'existing-placeholder',
      abortSignal: new AbortController().signal,
    })
    expect(result).toMatchObject({
      imageId: 'existing-placeholder',
      key: asset.storage_key,
      reused: true,
    })
    expect(fetchContents).toHaveBeenCalledTimes(1)
    expect(processImage).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
    expect(insert).not.toHaveBeenCalled()
  })
  it('rejects an incorrect browser checksum before claiming or uploading', async () => {
    await expect(
      storeImageFromUrlForContext(context, { ...input, sha256: 'a'.repeat(64) })
    ).rejects.toMatchObject({ statusCode: 400 })
    expect(rpc).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()
  })
  it('matches a stored file after metadata stripping without generating thumbnails', async () => {
    rpc.mockImplementation(async (name) => ({
      data:
        name === 'claim_image_content_upload'
          ? { status: 'claimed', asset }
          : name === 'find_ready_image_content_asset'
            ? { storage_key: 'legacy/existing.jpg' }
            : true,
      error: null,
    }))
    expect(await storeImageFromUrlForContext(context, input)).toMatchObject({
      key: 'legacy/existing.jpg',
      reused: true,
    })
    expect(put).not.toHaveBeenCalled()
    expect(resize).not.toHaveBeenCalled()
    expect(rpc).toHaveBeenCalledWith(
      'finish_image_content_upload',
      expect.objectContaining({ p_storage_key: 'legacy/existing.jpg', p_stored_sha256: storedHash })
    )
  })
  it('leaves a competing upload to finish and signals a retry', async () => {
    rpc.mockResolvedValue({ data: { status: 'busy' }, error: null })
    await expect(storeImageFromUrlForContext(context, input)).rejects.toMatchObject({
      statusCode: 409,
    })
    expect(put).not.toHaveBeenCalled()
  })
  it('releases the matching lease when S3 fails', async () => {
    put.mockRejectedValueOnce(new Error('S3 unavailable'))
    await expect(storeImageFromUrlForContext(context, input)).rejects.toThrow('S3 unavailable')
    expect(rpc).toHaveBeenCalledWith('release_image_content_upload', {
      p_asset_id: 'asset',
      p_lease_token: 'lease',
    })
    expect(rpc).not.toHaveBeenCalledWith('finish_image_content_upload', expect.anything())
  })
  it('rejects stale publication and never inserts an image', async () => {
    rpc.mockImplementation(async (name) => ({
      data: name === 'claim_image_content_upload' ? { status: 'claimed', asset } : false,
      error: null,
    }))
    await expect(uploadImageFromUrlForContext(context, input)).rejects.toMatchObject({
      statusCode: 409,
    })
    expect(insert).not.toHaveBeenCalled()
  })
  it('returns an existing authorized record without changing its metadata', async () => {
    const image = { id: 'existing', url: 'https://images.almostcrackd.ai/sha256/asset.jpeg' }
    rpc.mockImplementation(async (name) => ({
      data:
        name === 'claim_image_content_upload'
          ? { status: 'ready', asset }
          : name === 'find_image_content_duplicate'
            ? image
            : true,
      error: null,
    }))
    readImage.mockResolvedValue({ data: image, error: null })
    expect(await uploadImageFromUrlForContext(context, input)).toMatchObject({
      imageId: image.id,
      imageUrl: image.url,
      reused: true,
    })
    expect(insert).not.toHaveBeenCalled()
  })
  it('creates a separate private record while reusing an existing asset', async () => {
    rpc.mockImplementation(async (name) => ({
      data: name === 'claim_image_content_upload' ? { status: 'ready', asset } : null,
      error: null,
    }))
    expect(await uploadImageFromUrlForContext(context, input)).toMatchObject({
      imageId: 'new-image',
      reused: true,
    })
    expect(insert).toHaveBeenCalledWith(context, 'new-image', asset.storage_key, false)
    expect(put).not.toHaveBeenCalled()
  })
  it('honors RLS even when the registry has a candidate', async () => {
    rpc.mockResolvedValue({
      data: { id: 'private', url: 'https://images.almostcrackd.ai/private.jpg' },
      error: null,
    })
    readImage.mockResolvedValue({ data: null, error: null })
    expect(await findImageContentDuplicate(context, sourceHash)).toBeNull()
    expect(rpc).toHaveBeenCalledWith(
      'find_image_content_duplicate',
      expect.objectContaining({
        p_user_id: 'user',
        p_client_id: null,
        p_is_common_use: false,
        p_image_host: 'images.almostcrackd.ai',
      })
    )
  })
  it('validates a SHA-256 value without weakening exact byte matching', () => {
    expect(validateImageSha256(sourceHash.toUpperCase())).toBe(sourceHash)
    expect(() => validateImageSha256('invalid')).toThrow()
    expect(imageBytesSha256(Buffer.from('different'))).not.toBe(sourceHash)
  })
})
