import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createTestApp, signIn } from '../test-helpers.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

const get = (t: T, cookie?: string) => t.app.request('/api/agent', cookie ? { headers: { cookie } } : {})
const put = (t: T, cookie: string | undefined, body: unknown) =>
  t.app.request('/api/agent', { method: 'PUT', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) })
const read = async (res: Response) => (await res.json()) as { paused: { by: string; at: number } | null }

async function setup() {
  let now = 1_000
  const t = await createTestApp({ oauth: { now: () => now } })
  const admin = (await signIn(t, { email: 'admin@example.com', name: 'Ada' })).cookie
  const other = (await signIn(t, { email: 'admin@example.com', subject: 'second', name: 'Bo' })).cookie
  const member = (await signIn(t, { email: 'dev@example.com' })).cookie
  return { t, admin, other, member, tick: (ms: number) => void (now += ms) }
}

describe('/api/agent', () => {
  it('lets an admin pause and resume, and everyone signed in see by whom and since when', async () => {
    const { t, admin, member } = await setup()
    assert.deepEqual(await read(await get(t, member)), { paused: null })
    const res = await put(t, admin, { paused: true })
    assert.equal(res.status, 200)
    assert.deepEqual(await read(res), { paused: { by: 'Ada', at: 1_000 } })
    assert.deepEqual(await read(await get(t, member)), { paused: { by: 'Ada', at: 1_000 } })
    assert.deepEqual(await read(await put(t, admin, { paused: false })), { paused: null })
  })

  it('keeps who paused first', async () => {
    const { t, admin, other, tick } = await setup()
    await put(t, admin, { paused: true })
    tick(5_000)
    assert.deepEqual(await read(await put(t, other, { paused: true })), { paused: { by: 'Ada', at: 1_000 } })
  })

  it('refuses a member with 403 and a signed-out caller with 401, changing nothing', async () => {
    const { t, admin, member } = await setup()
    assert.equal((await put(t, member, { paused: true })).status, 403)
    assert.equal((await put(t, undefined, { paused: true })).status, 401)
    assert.equal((await get(t)).status, 401)
    assert.deepEqual(await read(await get(t, admin)), { paused: null })
    await put(t, admin, { paused: true })
    assert.equal((await put(t, member, { paused: false })).status, 403)
    assert.ok((await read(await get(t, admin))).paused)
    assert.equal((await put(t, admin, {})).status, 400)
  })
})
