// Test preload (node --import). Replaces fetch with an in-process fake of one Supabase project,
// so the real production build can be exercised end to end with no network access. Any request
// to another host throws. Only what the local image route and startup checks use is modelled.
export const FAKE_REF = 'fakefakefakefakefake'
const base = `https://${FAKE_REF}.supabase.co`
const PORT = process.env.PORT
const reference = sha => `http://127.0.0.1:${PORT}/local-images/content/${sha}`
export const SHA_PRIVATE = 'a'.repeat(64)
export const SHA_PUBLIC = 'b'.repeat(64)
const users = { 'owner-token': 'aaaaaaaa-0000-4000-8000-000000000001',
  'other-token': 'bbbbbbbb-0000-4000-8000-000000000002' }
const images = [
  { id: 'i1', url: reference(SHA_PRIVATE), profile_id: users['owner-token'], is_public: false, is_common_use: false },
  { id: 'i2', url: reference(SHA_PUBLIC), profile_id: users['other-token'], is_public: true, is_common_use: false },
]
const objects = { [`content/${SHA_PRIVATE}`]: 'private-jpeg', [`content/${SHA_PUBLIC}`]: 'public-jpeg' }

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json' } })
const realFetch = globalThis.fetch

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url)
  if (url.origin !== base) throw new TypeError(`network disabled in tests: ${url.origin}`)
  const headers = new Headers(init.headers ?? (typeof input === 'string' ? undefined : input.headers))
  const bearer = headers.get('authorization')?.replace(/^Bearer /, '')
  const path = url.pathname
  if (path === '/auth/v1/settings') return json({})
  if (path.startsWith('/storage/v1/bucket/')) return json({ id: 'nonchalant-local-images', public: false })
  if (path === '/auth/v1/user') {
    return users[bearer] ? json({ id: users[bearer], aud: 'authenticated', role: 'authenticated' })
      : json({ message: 'invalid JWT' }, 401)
  }
  if (path === '/rest/v1/auth_tokens') return json([])
  if (path === '/rest/v1/images') {
    // RLS: a user sees their own and public images; the anon key sees only public ones.
    const viewer = users[bearer]
    const wanted = url.searchParams.get('url')?.replace(/^eq\./, '')
    const rows = images.filter(image => image.url === wanted
      && (image.is_public || image.is_common_use || (viewer && image.profile_id === viewer)))
      .map(({ id }) => ({ id }))
    const accept = headers.get('accept') ?? ''
    if (accept.includes('vnd.pgrst.object')) {
      return rows.length ? json(rows[0]) : json({ code: 'PGRST116', message: 'no rows' }, 406)
    }
    return json(rows)
  }
  const object = path.match(/^\/storage\/v1\/object\/(?:authenticated\/)?nonchalant-local-images\/(.+)$/)
  if (object) {
    if (bearer !== process.env.SUPABASE_SERVICE_ROLE_KEY) return json({ message: 'unauthorized' }, 403)
    const body = objects[decodeURIComponent(object[1])]
    return body ? new Response(body, { headers: { 'Content-Type': 'image/jpeg' } })
      : json({ statusCode: '404', message: 'Object not found' }, 400)
  }
  return json({ message: `unmodelled ${init.method ?? 'GET'} ${path}` }, 500)
}
void realFetch
