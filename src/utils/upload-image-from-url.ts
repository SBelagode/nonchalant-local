import { createError } from 'h3'
import sharp from 'sharp'
import { v4 as uuidv4 } from 'uuid'
import { convertHeifToJpegBuffer } from '~/utils/convert-heif-to-jpeg-buffer'
import { fetchImageContents } from '~/utils/fetch-image-contents'
import { generateS3FileKey } from '~/utils/generate-s3-file-key'
import {
  isGifContentType,
  isHeifContentType,
  normalizeContentType,
} from '~/utils/image-content-type'
import { insertImageForContext } from '~/utils/insert-image'
import { resizeImage } from '~/utils/resize-image'
import { uploadImageToS3 } from '~/utils/upload-image-to-s3'
import type { RequestDbContext } from './request-db-context'
import {
  claimImageContentUpload,
  createImageContentDb,
  findImageContentDuplicate,
  imageBytesSha256,
  imageContentHost,
  validateImageSha256,
} from './image-content-hash'

const allowedContentTypes = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]

const THUMBNAIL_SIZES = {
  '320': { width: 320 },
  '480': { width: 480 },
  '640': { width: 640 },
  '750': { width: 750 },
  '828': { width: 828 },
  '1080': { width: 1080 },
  '1200': { width: 1200 },
  '1920': { width: 1920 },
  '2048': { width: 2048 },
  '3840': { width: 3840 },
} as const

export type UploadImageFromUrlInput = {
  imageUrl: string
  isCommonUse?: boolean
  sha256?: string
}

async function stripAllMetadata(buf: Buffer, contentType: string) {
  if (isGifContentType(contentType)) {
    return sharp(buf, { animated: true }).gif().toBuffer()
  }

  return sharp(buf).rotate().toBuffer()
}

// Replacements use the same download, metadata stripping, and thumbnail pipeline
// as API uploads, but commit the existing row's URL under their database lease.
export async function storeImageFromUrlForContext(
  context: RequestDbContext,
  input: UploadImageFromUrlInput,
  options?: { imageId: string; abortSignal: AbortSignal }
) {
  const imageId = options?.imageId ?? uuidv4()
  const { imageUrl } = input

  if (imageUrl == null) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Missing imageUrl in POST body',
    })
  }
  const expectedSha256 = input.sha256 === undefined ? undefined : validateImageSha256(input.sha256)

  const imageContents = options
    ? await fetchImageContents(imageUrl, options.abortSignal)
    : await fetchImageContents(imageUrl)
  const normalizedContentType = normalizeContentType(imageContents.contentType)

  if (!allowedContentTypes.includes(normalizedContentType)) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Bad Request',
      message: 'Invalid content-type in image contents',
    })
  }

  const originalBuffer = Buffer.from(imageContents.buffer)
  options?.abortSignal.throwIfAborted()
  const sourceSha256 = imageBytesSha256(originalBuffer)
  if (expectedSha256 !== undefined && expectedSha256 !== sourceSha256)
    throw createError({
      statusCode: 400,
      message: 'Uploaded image does not match its SHA-256 hash',
    })
  const contentDb = createImageContentDb()
  const claim = await claimImageContentUpload(sourceSha256, contentDb)
  if (claim.status === 'busy')
    throw createError({
      statusCode: 409,
      message: 'This image is already being uploaded. Please retry shortly.',
    })
  if (claim.status === 'ready') {
    if (!claim.asset.storage_key) throw new Error('Ready image has no storage key')
    return { imageId, key: claim.asset.storage_key, now: Date.now(), sourceSha256, reused: true }
  }
  const asset = claim.asset
  try {
    let processingBuffer: Buffer = originalBuffer
    let storageContentType = normalizedContentType

    if (isHeifContentType(normalizedContentType)) {
      processingBuffer = await convertHeifToJpegBuffer(originalBuffer)
      storageContentType = 'image/jpeg'
    }

    const storageActorId = 'sha256'
    const originalKey = generateS3FileKey(asset.id, normalizedContentType, storageActorId)
    const sanitizedOriginalBuffer = await stripAllMetadata(processingBuffer, storageContentType)
    const storedSha256 = imageBytesSha256(sanitizedOriginalBuffer)
    const { data: readyValue, error: readyError } = await contentDb.rpc(
      'find_ready_image_content_asset',
      {
        p_image_host: imageContentHost(),
        p_sha256: storedSha256,
      }
    )
    if (readyError) throw readyError
    const ready = readyValue as { storage_key?: string } | null
    if (ready?.storage_key) {
      const finish = await contentDb.rpc('finish_image_content_upload', {
        p_asset_id: asset.id,
        p_lease_token: asset.lease_token,
        p_storage_key: ready.storage_key,
        p_stored_sha256: storedSha256,
      })
      if (finish.error) throw finish.error
      if (!finish.data)
        throw createError({ statusCode: 409, message: 'Image upload lease expired. Please retry.' })
      return { imageId, key: ready.storage_key, now: Date.now(), sourceSha256, reused: true }
    }
    await uploadImageToS3(originalKey, storageContentType, sanitizedOriginalBuffer)

    const thumbnailPromises = Object.entries(THUMBNAIL_SIZES).map(
      async ([sizeName, dimensions]) => {
        try {
          const resizedBuffer = await resizeImage(
            processingBuffer,
            dimensions.width,
            storageContentType
          )
          const thumbnailKey = generateS3FileKey(
            asset.id,
            normalizedContentType,
            storageActorId,
            sizeName
          )
          await uploadImageToS3(thumbnailKey, storageContentType, resizedBuffer)

          return { size: sizeName, key: thumbnailKey, success: true }
        } catch (error) {
          return { size: sizeName, success: false, error: (error as Error).message }
        }
      }
    )

    await Promise.all(thumbnailPromises)
    options?.abortSignal.throwIfAborted()
    const { data: finished, error } = await contentDb.rpc('finish_image_content_upload', {
      p_asset_id: asset.id,
      p_lease_token: asset.lease_token,
      p_storage_key: originalKey,
      p_stored_sha256: storedSha256,
    })
    if (error) throw error
    if (!finished)
      throw createError({ statusCode: 409, message: 'Image upload lease expired. Please retry.' })

    return {
      imageId,
      key: originalKey,
      now: Date.now(),
      sourceSha256,
      reused: false,
    }
  } catch (error) {
    await Promise.resolve(
      contentDb.rpc('release_image_content_upload', {
        p_asset_id: asset.id,
        p_lease_token: asset.lease_token,
      })
    ).catch(() => undefined)
    throw error
  }
}

export async function uploadImageFromUrlForContext(
  context: RequestDbContext,
  input: UploadImageFromUrlInput,
  options?: { imageId: string; abortSignal: AbortSignal }
) {
  const stored = await storeImageFromUrlForContext(context, input, options)
  if (!options) {
    const existing = await findImageContentDuplicate(
      context,
      stored.sourceSha256,
      input.isCommonUse ?? false
    )
    if (existing)
      return {
        imageId: existing.id,
        imageUrl: existing.url,
        now: stored.now,
        reused: true,
        created: false,
      }
  }
  const image = await insertImageForContext(
    context,
    stored.imageId,
    stored.key,
    input.isCommonUse ?? false
  )
  return {
    imageId: image.id,
    imageUrl: image.url,
    now: stored.now,
    reused: stored.reused,
    created: true,
  }
}
