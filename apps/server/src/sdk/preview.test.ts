import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'
import { createTestApp, signIn } from '../test-helpers.ts'
import { issuePreviewToken, issueUploadToken, verifyUploadToken, PREVIEW_TOKEN_TTL_MS } from './tokens.ts'

type T = Awaited<ReturnType<typeof createTestApp>>

const ORIGIN = 'https://shop.example.com'
const PREVIEW = 'https://abc.trycloudflare.com'

const capture = (n: number) => ({
  n,
  url: 'https://shop.example.com/cart',
  capturedAt: 1_700_000_000_000,
  viewport: { width: 800, height: 600 },
  scroll: { x: 0, y: 0 },
  demo: false,
  events: [
    { type: 4, timestamp: 1, data: { href: 'https://shop.example.com/cart' } },
    { type: 2, timestamp: 2, data: {} },
  ],
  marks: [{ nodeId: 5, tag: 'button', text: 'Pay', selector: '#pay', rect: { x: 1, y: 2, width: 3, height: 4 } }],
})
const payload = (overrides: Record<string, unknown> = {}) => ({
  clientReportId: randomUUID(),
  note: 'Preview note [1]',
  url: `${PREVIEW}/cart`,
  capturedAt: 1_700_000_000_000,
  release: 'v1',
  device: { userAgent: 'test', viewport: { width: 800, height: 600, devicePixelRatio: 2 } },
  captures: [capture(1)],
  ...overrides,
})
const gz = (body: unknown) => new Uint8Array(gzipSync(Buffer.from(JSON.stringify(body))))

async function setup() {
  const t = await createTestApp()
  const now = Date.now()
  await t.db.insertInto('projects').values({ id: 'p1', name: 'Shop', public_key: 'pk_1', retention_days: 90, created_at: now }).execute()
  await t.db.insertInto('project_origins').values({ project_id: 'p1', origin: ORIGIN }).execute()
  const member = await signIn(t, { email: 'dev@example.com', name: 'Dev' })
  const userId = (await t.db.selectFrom('users').select('id').where('email', '=', 'dev@example.com').executeTakeFirstOrThrow()).id
  await t.db.insertInto('project_members').values({ project_id: 'p1', email_lower: 'dev@example.com', user_id: userId }).execute()
  const other = await signIn(t, { email: 'other@example.com', name: 'Other' })
  const otherId = (await t.db.selectFrom('users').select('id').where('email', '=', 'other@example.com').executeTakeFirstOrThrow()).id
  await t.db.insertInto('project_members').values({ project_id: 'p1', email_lower: 'other@example.com', user_id: otherId }).execute()
  const addItem = async (id: string, previewUrl: string | null = PREVIEW) => {
    await t.db
      .insertInto('feedback_items')
      .values({ id, project_id: 'p1', client_report_id: `c-${id}`, reporter_id: userId, note: 'n', url: ORIGIN, captured_at: now, release: null, blob_key: `k-${id}`, created_at: now, preview_url: previewUrl })
      .execute()
  }
  await addItem('i1')
  await addItem('i2')
  const preview = (itemId = 'i1', who = userId, audienceOrigin = PREVIEW) => issuePreviewToken(t.db, { userId: who, projectId: 'p1', itemId, audienceOrigin })
  return { t, member, other, userId, otherId, addItem, preview }
}

const bearer = (token: string, origin?: string, extra: Record<string, string> = {}) => ({ authorization: `Bearer ${token}`, ...(origin ? { origin } : {}), ...extra })
const upload = (t: T, token: string, body: unknown, origin?: string) =>
  t.app.request('/api/sdk/reports', { method: 'POST', headers: bearer(token, origin, { 'content-encoding': 'gzip' }), body: gz(body) })
const details = (t: T, token: string, origin?: string) => t.app.request('/api/sdk/token', { headers: bearer(token, origin) })
const preflight = (t: T, origin: string) => t.app.request('/api/sdk/reports', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } })
const setStatus = (t: T, itemId: string, status: string) => t.db.updateTable('feedback_items').set({ status }).where('id', '=', itemId).execute()
const comments = (t: T, itemId = 'i1') => t.db.selectFrom('feedback_comments').selectAll().where('item_id', '=', itemId).execute()

describe('preview tokens: issue and verify', () => {
  it('binds member, project, request and origin, with a 4 hour life', async () => {
    const { t, userId, preview } = await setup()
    const before = Date.now()
    const { token, expiresAt } = await preview()
    assert.match(token, /^nt_/)
    assert.ok(expiresAt >= before + PREVIEW_TOKEN_TTL_MS && expiresAt <= Date.now() + PREVIEW_TOKEN_TTL_MS)
    assert.equal(PREVIEW_TOKEN_TTL_MS, 4 * 60 * 60 * 1000)
    const row = await t.db.selectFrom('upload_tokens').selectAll().executeTakeFirstOrThrow()
    assert.equal(row.report_count, 0)
    assert.deepEqual(await verifyUploadToken(t.db, token), { tokenId: row.id, userId, projectId: 'p1', expiresAt, itemId: 'i1', audienceOrigin: PREVIEW })
  })

  it('a newer token revokes the same member\'s earlier one for the same request only', async () => {
    const { t, userId, otherId, preview } = await setup()
    const first = await preview('i1', userId)
    const otherMember = await preview('i1', otherId)
    const otherItem = await preview('i2', userId)
    const ordinary = await issueUploadToken(t.db, { userId, projectId: 'p1' })
    const second = await preview('i1', userId)
    assert.equal(await verifyUploadToken(t.db, first.token), null)
    assert.ok(await verifyUploadToken(t.db, second.token))
    assert.ok(await verifyUploadToken(t.db, otherMember.token))
    assert.ok(await verifyUploadToken(t.db, otherItem.token))
    assert.ok(await verifyUploadToken(t.db, ordinary.token))
  })

  it('stops working when expired, and when the request is done or dismissed', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    for (const status of ['done', 'dismissed']) {
      await setStatus(t, 'i1', status)
      assert.equal(await verifyUploadToken(t.db, token), null)
    }
    for (const status of ['new', 'in_progress']) {
      await setStatus(t, 'i1', status)
      assert.ok(await verifyUploadToken(t.db, token))
    }
    await t.db.updateTable('upload_tokens').set({ expires_at: Date.now() - 1 }).execute()
    assert.equal(await verifyUploadToken(t.db, token), null)
  })

  it('ordinary tokens ignore request status', async () => {
    const { t, userId } = await setup()
    await setStatus(t, 'i1', 'done')
    const { token } = await issueUploadToken(t.db, { userId, projectId: 'p1' })
    assert.ok(await verifyUploadToken(t.db, token))
  })
})

describe('preview tokens: scope', () => {
  it('is rejected on every other route, including the console API', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    const h = bearer(token)
    for (const [path, method] of [
      ['/api/me', 'GET'],
      ['/api/projects', 'GET'],
      ['/api/projects/p1/feedback', 'GET'],
      ['/api/projects/p1/feedback/i1', 'GET'],
      ['/api/projects/p1/feedback/i1/comments', 'POST'],
      ['/api/projects/p1/feedback/i1/preview-token', 'POST'],
    ] as const) {
      const res = await t.app.request(path, { method, headers: h })
      assert.equal(res.status, 401, `${method} ${path}`)
    }
  })

  it('works on POST /reports, GET /token and DELETE /token', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    assert.equal((await details(t, token, PREVIEW)).status, 200)
    assert.equal((await upload(t, token, payload(), PREVIEW)).status, 201)
    const del = await t.app.request('/api/sdk/token', { method: 'DELETE', headers: bearer(token, PREVIEW) })
    assert.equal(del.status, 204)
    assert.equal(del.headers.get('access-control-allow-origin'), PREVIEW)
    assert.equal(await verifyUploadToken(t.db, token), null)
  })

  it('DELETE from another origin is 403 and keeps the token; without Origin it works', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    assert.equal((await t.app.request('/api/sdk/token', { method: 'DELETE', headers: bearer(token, ORIGIN) })).status, 403)
    assert.ok(await verifyUploadToken(t.db, token))
    assert.equal((await t.app.request('/api/sdk/token', { method: 'DELETE', headers: bearer(token) })).status, 204)
    assert.equal(await verifyUploadToken(t.db, token), null)
  })

  it('an ordinary token is unaffected on /reports and gets 404 from GET /token', async () => {
    const { t, userId } = await setup()
    const { token } = await issueUploadToken(t.db, { userId, projectId: 'p1' })
    const res = await upload(t, token, payload(), ORIGIN)
    assert.equal(res.status, 201)
    const body = (await res.json()) as Record<string, unknown>
    assert.deepEqual(Object.keys(body), ['id'])
    assert.equal((await t.db.selectFrom('feedback_items').select('id').where('project_id', '=', 'p1').execute()).length, 3)
    const d = await details(t, token, ORIGIN)
    assert.equal(d.status, 404)
    assert.deepEqual(await d.json(), { error: 'not_found' })
  })
})

describe('preview tokens: origin rules', () => {
  it('accepts the audience origin with ACAO even though the project list lacks it', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    const res = await upload(t, token, payload(), PREVIEW)
    assert.equal(res.status, 201)
    assert.equal(res.headers.get('access-control-allow-origin'), PREVIEW)
  })

  it('rejects any other origin, including a project origin, with 403 and stores nothing', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    for (const origin of [ORIGIN, 'https://evil.example', 'null']) {
      const res = await upload(t, token, payload(), origin)
      assert.equal(res.status, 403)
      assert.equal(res.headers.get('access-control-allow-origin'), null)
    }
    assert.equal((await comments(t)).length, 0)
    assert.equal((await t.db.selectFrom('upload_tokens').select('report_count').executeTakeFirstOrThrow()).report_count, 0)
  })

  it('allows requests without an Origin header', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    assert.equal((await upload(t, token, payload())).status, 201)
  })

  it('answers a preflight for a live token\'s origin only', async () => {
    const { t, preview } = await setup()
    assert.equal((await preflight(t, PREVIEW)).status, 403)
    const { token } = await preview()
    const res = await preflight(t, PREVIEW)
    assert.equal(res.status, 204)
    assert.equal(res.headers.get('access-control-allow-origin'), PREVIEW)
    assert.match(res.headers.get('access-control-allow-methods') ?? '', /GET/)
    assert.equal((await preflight(t, 'https://other.trycloudflare.com')).status, 403)
    assert.equal((await preflight(t, ORIGIN)).status, 204)

    await setStatus(t, 'i1', 'dismissed')
    assert.equal((await preflight(t, PREVIEW)).status, 403)
    await setStatus(t, 'i1', 'new')
    assert.equal((await preflight(t, PREVIEW)).status, 204)
    await t.db.updateTable('upload_tokens').set({ expires_at: Date.now() - 1 }).execute()
    assert.equal((await preflight(t, PREVIEW)).status, 403)
    void token
  })

  it('a preflight stops after revocation (replacement)', async () => {
    const { t, preview } = await setup()
    await preview()
    assert.equal((await preflight(t, PREVIEW)).status, 204)
    await t.db.updateTable('upload_tokens').set({ revoked_at: Date.now() }).execute()
    assert.equal((await preflight(t, PREVIEW)).status, 403)
  })

  it('lets the audience read a 401 for an ended token', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    await preview() // replaces the first; its origin is still live through the new one
    const res = await upload(t, token, payload(), PREVIEW)
    assert.equal(res.status, 401)
    assert.equal(res.headers.get('access-control-allow-origin'), PREVIEW)
  })
})

describe('GET /api/sdk/token', () => {
  it('returns expiry and the member, nothing about the request', async () => {
    const { t, preview } = await setup()
    const { token, expiresAt } = await preview()
    const res = await details(t, token, PREVIEW)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('access-control-allow-origin'), PREVIEW)
    assert.deepEqual(await res.json(), { expiresAt, user: { name: 'Dev', email: 'dev@example.com' } })
  })

  it('rejects another origin with 403', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    assert.equal((await details(t, token, 'https://evil.example')).status, 403)
  })

  it('is 401 without a token or for a finished request', async () => {
    const { t, preview } = await setup()
    assert.equal((await t.app.request('/api/sdk/token')).status, 401)
    const { token } = await preview()
    await setStatus(t, 'i1', 'done')
    assert.equal((await details(t, token, PREVIEW)).status, 401)
  })
})

describe('reports from a preview', () => {
  it('becomes a comment on the request, authored by the member, with its own captures', async () => {
    const { t, userId, preview } = await setup()
    const { token } = await preview()
    const body = payload()
    const res = await upload(t, token, body, PREVIEW)
    assert.equal(res.status, 201)
    const json = (await res.json()) as { id: string; commentId: string }
    assert.equal(json.id, 'i1')
    const rows = await comments(t)
    assert.equal(rows.length, 1)
    const c = rows[0]!
    assert.equal(c.id, json.commentId)
    assert.equal(c.kind, 'report')
    assert.equal(c.author_user_id, userId)
    assert.equal(c.author_label, 'Dev')
    assert.equal(c.body, 'Preview note [1]')
    assert.equal(c.capture_count, 1)
    assert.equal(c.client_report_id, body.clientReportId)
    assert.equal((await t.db.selectFrom('feedback_items').select('id').execute()).length, 2)
    assert.equal((await t.db.selectFrom('upload_tokens').select('report_count').executeTakeFirstOrThrow()).report_count, 1)
  })

  it('a retry returns 200 with the same comment and creates no second one', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    const body = payload()
    const first = (await (await upload(t, token, body, PREVIEW)).json()) as { commentId: string }
    const retry = await upload(t, token, body, PREVIEW)
    assert.equal(retry.status, 200)
    assert.deepEqual(await retry.json(), { id: 'i1', commentId: first.commentId })
    assert.equal((await comments(t)).length, 1)
    assert.equal((await t.db.selectFrom('upload_tokens').select('report_count').executeTakeFirstOrThrow()).report_count, 1)
  })

  it('leaves an approval in place', async () => {
    const { t, userId, preview } = await setup()
    await t.db.updateTable('feedback_items').set({ status: 'approved', approved_by: userId, approved_at: Date.now() }).where('id', '=', 'i1').execute()
    const { token } = await preview()
    assert.equal((await upload(t, token, payload(), PREVIEW)).status, 201)
    const item = await t.db.selectFrom('feedback_items').selectAll().where('id', '=', 'i1').executeTakeFirstOrThrow()
    assert.equal(item.status, 'approved')
    assert.equal(item.approved_by, userId)
  })

  it('rejects the 51st report with 429 and stores nothing', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    await t.db.updateTable('upload_tokens').set({ report_count: 49 }).execute()
    assert.equal((await upload(t, token, payload(), PREVIEW)).status, 201)
    const blobsBefore = (await comments(t)).length
    const res = await upload(t, token, payload(), PREVIEW)
    assert.equal(res.status, 429)
    assert.deepEqual(await res.json(), { error: 'too_many_reports' })
    assert.equal((await comments(t)).length, blobsBefore)
    assert.equal((await t.db.selectFrom('upload_tokens').select('report_count').executeTakeFirstOrThrow()).report_count, 50)
  })

  it('keeps the same validation as ordinary reports', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    assert.equal((await upload(t, token, { nope: true }, PREVIEW)).status, 400)
    const noGzip = await t.app.request('/api/sdk/reports', { method: 'POST', headers: bearer(token, PREVIEW), body: '{}' })
    assert.equal(noGzip.status, 415)
    assert.equal((await comments(t)).length, 0)
  })

  it('is rejected after the request is dismissed', async () => {
    const { t, preview } = await setup()
    const { token } = await preview()
    await setStatus(t, 'i1', 'dismissed')
    assert.equal((await upload(t, token, payload(), PREVIEW)).status, 401)
    assert.equal((await comments(t)).length, 0)
  })
})
