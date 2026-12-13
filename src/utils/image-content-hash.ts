import { createHash } from 'node:crypto'
import { createError } from 'h3'
import { createCaptionJobDb } from './caption-job-db'
import type { RequestDbContext } from './request-db-context'

export type ImageContentAsset = {
  id: string
  storage_key: string | null
  source_sha256: string
  stored_sha256: string | null
  lease_token: string | null
}
type HashClaim = { status: 'ready' | 'claimed'; asset: ImageContentAsset } | { status: 'busy' }
type HashRpcResult = { data: unknown; error: unknown }
export type ImageContentDb = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<HashRpcResult>
}

// Same trusted backend credentials as the durable jobs. Never exposed to the
// browser; ordinary image inserts and authorization still use the caller JWT.
export function createImageContentDb(): ImageContentDb {
  return createCaptionJobDb() as unknown as ImageContentDb
}
export function imageContentHost() {
  const root = process.env.BASE_DOMAIN
  if (root !== 'almostcrackd.ai' && root !== 'crackd.ai')
    throw new Error('Invalid image environment')
  return `images.${root}`
}
export function imageBytesSha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex')
}
export function validateImageSha256(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/i.test(value))
    throw createError({ statusCode: 400, message: 'Invalid image SHA-256 hash' })
  return value.toLowerCase()
}
export async function findImageContentDuplicate(
  context: RequestDbContext,
  sha256: string,
  isCommonUse = false,
  db = createImageContentDb()
) {
  const { data, error } = await db.rpc('find_image_content_duplicate', {
    p_image_host: imageContentHost(),
    p_sha256: validateImageSha256(sha256),
    p_user_id: context.type === 'user' ? context.userId : null,
    p_client_id: context.type === 'machine' ? context.clientId : null,
    p_is_common_use: isCommonUse,
  })
  if (error) throw error
  if (!data) return null
  const candidate = data as { id: string; url: string }
  // Recheck access with the user's JWT, including current RLS policies.
  const result = await context.supabase
    .from('images')
    .select('id,url')
    .eq('id', candidate.id)
    .maybeSingle()
  if (result.error) throw result.error
  return result.data?.url === candidate.url ? { id: result.data.id, url: candidate.url } : null
}
export async function claimImageContentUpload(sha256: string, db: ImageContentDb) {
  const { data, error } = await db.rpc('claim_image_content_upload', {
    p_image_host: imageContentHost(),
    p_sha256: sha256,
  })
  if (error) throw error
  if (!data) throw new Error('Image hash claim returned no result')
  return data as HashClaim
}
