import { createError } from 'h3'
import { authenticateRequest, requireScope } from '~/utils/authenticate-request'
import { createRequestDbContext } from '~/utils/request-db-context'
import { uploadImageFromUrlForContext } from '~/utils/upload-image-from-url'
import { isLocalMode } from '~/local/config'
import { localUploadImageFromUrl } from '~/local/image-upload'

export default defineEventHandler(async (event) => {
  try {
    const principal = await authenticateRequest(event)
    requireScope(principal, 'images:write')
    const context = createRequestDbContext(principal)

    const body = await readBody<{
      imageUrl: string
      isCommonUse: boolean
      sha256?: string
    }>(event)

    if (isLocalMode()) return await localUploadImageFromUrl(context, body ?? {})

    return await uploadImageFromUrlForContext(context, {
      ...body,
      isCommonUse: body.isCommonUse === true,
    })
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
