import { createError } from 'h3'
import { v4 as uuidv4 } from 'uuid'
import { authenticateRequest, requireScope } from '~/utils/authenticate-request'
import { generateCdnUrlForPresignedUrl } from '~/utils/generate-cdn-url-for-presigned-url'
import { generatePresignedUrl } from '~/utils/generate-presigned-url'
import { generateS3FileKey } from '~/utils/generate-s3-file-key'
import { normalizeContentType } from '~/utils/image-content-type'
import { findImageContentDuplicate, validateImageSha256 } from '~/utils/image-content-hash'
import { createRequestDbContext } from '~/utils/request-db-context'
import { isLocalMode } from '~/local/config'
import { localPresign } from '~/local/image-upload'

const allowedContentTypes = [
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]

export default defineEventHandler(async (event) => {
  try {
    const filename = uuidv4()
    const principal = await authenticateRequest(event)
    requireScope(principal, 'images:write')

    const { contentType, sha256, isCommonUse } = await readBody(event)
    if (isLocalMode()) {
      if (!allowedContentTypes.includes(normalizeContentType(String(contentType ?? '')))) {
        throw createError({ statusCode: 400, message: 'Invalid Content-Type' })
      }
      return await localPresign(createRequestDbContext(principal), { sha256, isCommonUse })
    }

    if (!contentType) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        message: 'Missing contentType in request body',
      })
    }

    const normalizedContentType = normalizeContentType(contentType)

    if (!allowedContentTypes.includes(normalizedContentType)) {
      throw createError({
        statusCode: 400,
        statusMessage: 'Bad Request',
        message: 'Invalid Content-Type',
      })
    }
    if (sha256 !== undefined) {
      const image = await findImageContentDuplicate(
        createRequestDbContext(principal),
        validateImageSha256(sha256),
        isCommonUse === true
      )
      if (image) return { image, reused: true }
    }

    const storageActorId = principal.type === 'user' ? principal.userId : principal.clientId
    const key = generateS3FileKey(filename, normalizedContentType, storageActorId)
    const cdnUrl = generateCdnUrlForPresignedUrl(key)
    const presignedUrl = await generatePresignedUrl(key, normalizedContentType)

    return {
      presignedUrl,
      cdnUrl,
    }
  } catch (error: unknown) {
    console.error(error)
    const e = error as Partial<{
      statusCode: number
      statusMessage: string
      message: string
      data: unknown
    }> &
      Error
    throw createError({
      statusCode: e?.statusCode || 500,
      statusMessage: e?.statusMessage || 'Server Error',
      message: e?.message || 'Unexpected error',
      data: e?.data,
    })
  }
})
