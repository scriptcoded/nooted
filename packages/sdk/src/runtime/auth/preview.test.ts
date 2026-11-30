import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'

const g = globalThis as any
const session = new Map<string, string>()
const local = new Map<string, string>()
let replaced: unknown[][] = []
let calls: { url: string; auth: string }[] = []
let answer: () => Promise<any> = async () => ({ status: 200, json: async () => ({}) })

g.sessionStorage = { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) }
g.localStorage = { getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => void local.set(k, v), removeItem: (k: string) => void local.delete(k) }
g.location = { hash: '', pathname: '/p', search: '?q=1', href: 'https://app.test/p' }
g.history = { state: { s: 1 }, replaceState: (...a: unknown[]) => void replaced.push(a) }
g.window = { nooted: { k: 'key1', u: 'https://nooted.test' } }
g.fetch = async (url: string, init: any) => {
  calls.push({ url, auth: init?.headers?.authorization })
  return answer()
}

const { takePreviewToken, startPreview, hydratePreview, expirePreview, leavePreview, PREVIEW_KEY } = await import('./preview.ts')
const { getState, setState } = await import('../state.ts')
const { loadToken } = await import('./token.ts')
const { upload } = await import('../upload/client.ts')

const details = { expiresAt: Date.now() + 3_600_000, user: { name: 'Ada', email: 'ada@x.test' } }
const ok = async () => ({ status: 200, json: async () => details })

beforeEach(async () => {
  session.clear()
  local.clear()
  replaced = []
  calls = []
  g.location.hash = ''
  answer = ok
  leavePreview() // resets held token and flags
  setState({ token: null, previewMode: false, previewExpired: false })
})

test('no token and no fragment: ordinary page, nothing happens', () => {
  assert.equal(startPreview(), false)
  assert.equal(getState().previewMode, false)
  assert.equal(calls.length, 0)
})

test('held token: details call hydrates the stored token, tab only', async () => {
  session.set(PREVIEW_KEY, 'T1')
  assert.equal(startPreview(), true)
  assert.equal(getState().previewMode, true)
  await hydratePreview()
  assert.deepEqual(calls, [{ url: 'https://nooted.test/api/sdk/token', auth: 'Bearer T1' }])
  assert.deepEqual(loadToken('key1'), { token: 'T1', ...details })
  assert.deepEqual(getState().token, { token: 'T1', ...details })
  assert.equal(local.has('nooted:enabled'), false)
  assert.equal(replaced.length, 0)
})

test('fragment fallback: consumed, stored for this tab, other fragment content kept', () => {
  g.location.hash = '#/settings&nooted=T2'
  assert.equal(takePreviewToken(), 'T2')
  assert.equal(session.get(PREVIEW_KEY), 'T2')
  assert.deepEqual(replaced, [[{ s: 1 }, '', '/p?q=1#/settings']])
  g.location.hash = '#nooted=T3'
  leavePreview()
  assert.equal(takePreviewToken(), 'T3')
  assert.deepEqual(replaced[1], [{ s: 1 }, '', '/p?q=1'])
})

test('401 or 403 at details: forgets both keys and marks expired', async () => {
  for (const status of [401, 403]) {
    session.set(PREVIEW_KEY, 'T1')
    answer = async () => ({ status, json: async () => ({}) })
    startPreview()
    await hydratePreview()
    assert.equal(session.has(PREVIEW_KEY), false)
    assert.equal(loadToken('key1'), null)
    assert.equal(getState().previewExpired, true)
    assert.equal(getState().token, null)
    leavePreview()
  }
})

test('network error keeps the token and a later hydrate succeeds', async () => {
  session.set(PREVIEW_KEY, 'T1')
  answer = async () => {
    throw new Error('offline')
  }
  const warn = console.warn
  console.warn = () => {}
  startPreview()
  await hydratePreview()
  console.warn = warn
  assert.equal(session.get(PREVIEW_KEY), 'T1')
  assert.equal(getState().previewExpired, false)
  assert.equal(getState().token, null)
  answer = ok
  await hydratePreview()
  assert.equal(getState().token?.token, 'T1')
})

test('expirePreview does nothing outside preview mode', () => {
  session.set(PREVIEW_KEY, 'T1')
  expirePreview()
  assert.equal(session.get(PREVIEW_KEY), 'T1')
})

test('upload 403 counts as unauthorized only in preview mode', async () => {
  answer = async () => ({ status: 403, arrayBuffer: async () => new ArrayBuffer(0) })
  const warn = console.warn
  console.warn = () => {}
  assert.equal(await upload(new Uint8Array(), 'T', 'https://nooted.test'), 'permanent')
  setState({ previewMode: true })
  assert.equal(await upload(new Uint8Array(), 'T', 'https://nooted.test'), 'unauthorized')
  console.warn = warn
})
