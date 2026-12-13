// End-to-end HTTP test of the image route in the real production build (.output), including
// Nitro's catch-all routing, the local guard middleware, the route allowlist, bearer-token
// authentication, the RLS check and the storage download. Supabase is an in-process fake
// (support/fake-supabase-fetch.mjs) and every other host is refused, so nothing leaves the machine.
// Run after `npm run local:build`.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { request } from 'node:http'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('..', import.meta.url))
const PORT = String(4900 + Math.floor(Math.random() * 90))
const ref = 'fakefakefakefakefake'
const SHA_PRIVATE = 'a'.repeat(64)
const SHA_PUBLIC = 'b'.repeat(64)
let server
let output = ''

function get(path, { token, host = `127.0.0.1:${PORT}`, origin } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port: PORT, path, method: 'GET',
      headers: { Host: host, ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(origin ? { Origin: origin } : {}) } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers,
        body: Buffer.concat(chunks).toString() }))
    })
    req.on('error', reject)
    req.end()
  })
}

before(async () => {
  assert.ok(existsSync(`${repo}/.output/server/index.mjs`), 'run npm run local:build first')
  server = spawn(process.execPath, ['--import', './scripts/support/fake-supabase-fetch.mjs',
    '.output/server/index.mjs'], {
    cwd: repo,
    env: {
      PATH: process.env.PATH, NONCHALANT_LOCAL_DEV: 'true', HOST: '127.0.0.1', PORT,
      LOCAL_SUPABASE_PROJECT_REF: ref, SUPABASE_URL: `https://${ref}.supabase.co`,
      SUPABASE_ANON_KEY: 'sb_publishable_fake', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_fake',
    },
  })
  server.stdout.on('data', data => { output += data })
  server.stderr.on('data', data => { output += data })
  for (let i = 0; i < 300 && !/Local Nonchalant ready/.test(output); i++) {
    if (server.exitCode !== null) break
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  assert.match(output, /Local Nonchalant ready/, output)
})
after(() => server?.kill())

test('the owner gets their private image bytes, not a redirect or signed URL', async () => {
  const res = await get(`/local-images/content/${SHA_PRIVATE}`, { token: 'owner-token' })
  assert.equal(res.status, 200)
  assert.equal(res.body, 'private-jpeg')
  assert.equal(res.headers['content-type'], 'image/jpeg')
  assert.equal(res.headers['cache-control'], 'private, max-age=300')
  assert.equal(res.headers['x-content-type-options'], 'nosniff')
  assert.equal(res.headers.location, undefined)
  assert.doesNotMatch(JSON.stringify(res.headers), /token=|\/sign\//)
})

test('someone who knows the URL but is not the owner gets 404', async () => {
  assert.equal((await get(`/local-images/content/${SHA_PRIVATE}`, { token: 'other-token' })).status, 404)
  assert.equal((await get(`/local-images/content/${SHA_PRIVATE}`)).status, 404, 'no token')
})

test('a forged token is rejected, not treated as anonymous', async () => {
  assert.equal((await get(`/local-images/content/${SHA_PUBLIC}`, { token: 'forged' })).status, 401)
})

test('public images load in a plain <img> with no token', async () => {
  const res = await get(`/local-images/content/${SHA_PUBLIC}`)
  assert.equal(res.status, 200)
  assert.equal(res.body, 'public-jpeg')
})

test('nested and malformed paths never reach storage', async () => {
  for (const path of [
    '/local-images/uploads/e80edbe1-da14-4130-a294-acb6f2d16d10/928c91f1-3cd4-443d-97f2-d12e8cefe612',
    `/local-images/content/${SHA_PRIVATE}/extra`,
    '/local-images/content/../../etc/passwd',
    '/local-images/content/%2e%2e%2fsecret',
    `/local-images/content/${'A'.repeat(64)}`,
    '/local-images/',
  ]) {
    const res = await get(path, { token: 'owner-token' })
    assert.equal(res.status, 404, path)
  }
})

test('the guard still refuses foreign Host headers and origins', async () => {
  assert.equal((await get(`/local-images/content/${SHA_PUBLIC}`, { host: 'evil.example' })).status, 421)
  assert.equal((await get(`/local-images/content/${SHA_PUBLIC}`, { origin: 'https://evil.example' })).status, 403)
  assert.equal((await get('/pipeline/quick-study-job')).status, 404)
})

test('the server log contains no tokens or keys', () => {
  for (const secret of ['owner-token', 'other-token', 'sb_secret_fake']) {
    assert.equal(output.includes(secret), false, secret)
  }
})
