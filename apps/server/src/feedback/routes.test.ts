import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'
import { ReportPayload } from '@nooted/shared'
import { hc } from 'hono/client'
import type { AppType } from '../app.ts'
import { issueUploadToken } from '../sdk/tokens.ts'
import { createTestApp, signIn } from '../test-helpers.ts'
import { createAgentRepo } from '../projects/agent-repo.ts'
import { createActivityRepo } from './activity-repo.ts'
import { createDeploymentRepo } from './deployment-repo.ts'
import { createFeedbackRepo } from './repo.ts'
import { createReportStore } from './report-store.ts'

const events = (n: number) => [
  { type: 4, timestamp: 1000 * n, data: { href: 'https://shop.example.com/cart' } },
  { type: 2, timestamp: 1000 * n + 250, data: { marker: n } },
  { type: 3, timestamp: 1000 * n + 4000, data: {} },
]

const capture = (n: number, overrides: Record<string, unknown> = {}) => ({
  n,
  url: 'https://shop.example.com/cart',
  capturedAt: 1_700_000_000_000,
  viewport: { width: 800, height: 600 },
  scroll: { x: 0, y: 0 },
  demo: false,
  events: events(n),
  marks: [{ nodeId: 5, tag: 'button', text: 'Pay', selector: '#pay', rect: { x: 1, y: 2, width: 3, height: 4 } }],
  ...overrides,
})

const device = { userAgent: 'test', viewport: { width: 800, height: 600, devicePixelRatio: 2 } }

const payload = (overrides: Record<string, unknown> = {}) => ({
  clientReportId: randomUUID(),
  note: 'Look at [1] and [2]',
  url: 'https://shop.example.com/cart',
  capturedAt: 1_700_000_000_000,
  release: 'v1',
  device,
  captures: [capture(1), capture(2)],
  ...overrides,
})
const gz = (body: unknown) => gzipSync(Buffer.from(JSON.stringify(body)))

async function setup(clock?: () => number) {
  const t = await createTestApp(clock ? { oauth: { now: clock } } : {})
  const now = Date.now()
  for (const id of ['p1', 'p2']) {
    await t.db.insertInto('projects').values({ id, name: id, public_key: `pk_${id}`, retention_days: 90, created_at: now }).execute()
  }
  await t.db.insertInto('project_origins').values({ project_id: 'p1', origin: 'https://shop.example.com' }).execute()
  const member = await signIn(t, { email: 'dev@example.com', name: 'Dev' })
  const userId = (await t.db.selectFrom('users').select('id').where('email', '=', 'dev@example.com').executeTakeFirstOrThrow()).id
  for (const p of ['p1', 'p2']) {
    await t.db.insertInto('project_members').values({ project_id: p, email_lower: 'dev@example.com', user_id: userId }).execute()
  }
  const upload = async (body: unknown, projectId = 'p1') => {
    const { token } = await issueUploadToken(t.db, { userId, projectId })
    const res = await t.app.request('/api/sdk/reports', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-encoding': 'gzip', 'content-type': 'application/json' },
      body: new Uint8Array(gz(body)),
    })
    assert.equal(res.status, 201)
    return ((await res.json()) as { id: string }).id
  }
  const get = (path: string, cookie: string | null = member.cookie, headers: Record<string, string> = {}) =>
    t.app.request(`/api/projects${path}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } })
  return { t, member, userId, upload, get }
}

type Comment = Record<string, any>
type Detail = Record<string, any> & { comments: Comment[] }

async function followUp(s: Awaited<ReturnType<typeof setup>>, itemId: string, overrides: Record<string, unknown> = {}) {
  const body = payload({ note: 'Follow-up on [1]', url: 'https://shop.example.com/pay', release: 'v2', captures: [capture(7, { n: 1, url: 'https://shop.example.com/pay' })], ...overrides })
  const comment = await createFeedbackRepo(s.t.db).addReportComment('p1', itemId, { id: s.userId, name: 'Dev' }, { payload: ReportPayload.parse(body), compressed: new Uint8Array(gz(body)) }, { blobs: s.t.blobs })
  return comment!
}

describe('GET /api/projects/:id/feedback/:itemId', () => {
  it('returns the detail without any events, the original report as the first comment', async () => {
    const { upload, get } = await setup()
    const id = await upload(payload())
    const res = await get(`/p1/feedback/${id}`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'private, no-cache')
    const text = await res.text()
    assert.ok(!text.includes('events') && !text.includes('marker') && !text.includes('blob') && !text.includes('Blob'))
    const body = JSON.parse(text) as Detail
    assert.equal(body.id, id)
    assert.equal(body.note, 'Look at [1] and [2]')
    assert.equal(body.status, 'new')
    assert.equal(body.release, 'v1')
    for (const k of ['captures', 'device', 'legacy']) assert.ok(!(k in body), k)
    assert.deepEqual(body.reporter, { id: body.reporter.id, name: 'Dev', email: 'dev@example.com' })
    assert.equal(body.comments.length, 1)
    const first = body.comments[0]!
    assert.equal(first.id, id)
    assert.equal(first.kind, 'report')
    assert.equal(first.body, 'Look at [1] and [2]')
    assert.equal(first.authorKind, 'user')
    assert.deepEqual(first.attachments, [])
    assert.deepEqual(Object.keys(first.report).sort(), ['capturedAt', 'captures', 'device', 'legacy', 'release', 'url'])
    assert.equal(first.report.url, 'https://shop.example.com/cart')
    assert.equal(first.report.release, 'v1')
    assert.equal(first.report.legacy, false)
    assert.deepEqual(first.report.device, device)
    assert.equal(first.report.captures.length, 2)
    assert.deepEqual(Object.keys(first.report.captures[0]).sort(), ['capturedAt', 'demo', 'durationMs', 'marks', 'n', 'scroll', 'url', 'viewport'])
    assert.equal(first.report.captures[0].n, 1)
    assert.equal(first.report.captures[0].durationMs, 4000)
    assert.equal(first.report.captures[0].marks[0].selector, '#pay')
  })

  it('lists an original and a follow-up report comment, each with its own captures', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const extra = await followUp(s, id)
    const text = await (await s.get(`/p1/feedback/${id}`)).text()
    assert.ok(!text.includes('events') && !text.includes('marker') && !text.includes('reports/'))
    const body = JSON.parse(text) as Detail
    assert.deepEqual(body.comments.map((c) => c.id), [id, extra.id])
    const [orig, next] = body.comments as [Comment, Comment]
    assert.equal(orig.report.captures.length, 2)
    assert.equal(next.kind, 'report')
    assert.equal(next.body, 'Follow-up on [1]')
    assert.equal(next.report.url, 'https://shop.example.com/pay')
    assert.equal(next.report.release, 'v2')
    assert.equal(next.report.captures.length, 1)
    assert.equal(next.report.captures[0].n, 1)
    assert.equal(next.report.captures[0].url, 'https://shop.example.com/pay')
    assert.notEqual(next.report.captures[0].url, orig.report.captures[0].url)
    assert.equal(body.note, 'Look at [1] and [2]', 'the item summary stays the original')
  })

  it('answers 304 for a matching If-None-Match, a new ETag after a status change and after a report comment is added', async () => {
    const s = await setup()
    const { t, get } = s
    const id = await s.upload(payload())
    const first = await get(`/p1/feedback/${id}`)
    const etag = first.headers.get('etag')
    assert.ok(etag)
    const again = await get(`/p1/feedback/${id}`, undefined, { 'if-none-match': etag })
    assert.equal(again.status, 304)
    assert.equal(await again.text(), '')
    assert.equal((await get(`/p1/feedback/${id}`)).headers.get('etag'), etag, 'stable')
    await followUp(s, id)
    const added = await get(`/p1/feedback/${id}`, undefined, { 'if-none-match': etag })
    assert.equal(added.status, 200)
    const etag2 = added.headers.get('etag')!
    assert.notEqual(etag2, etag)
    await t.db.updateTable('feedback_items').set({ status: 'done' }).where('id', '=', id).execute()
    const changed = await get(`/p1/feedback/${id}`, undefined, { 'if-none-match': etag2 })
    assert.equal(changed.status, 200)
    assert.notEqual(changed.headers.get('etag'), etag2)
  })

  it('serves a pre-capture report as a legacy report comment', async () => {
    const { t, userId, get } = await setup()
    const blob = gz({
      clientReportId: randomUUID(), note: 'old note', url: 'https://shop.example.com/x', capturedAt: 1_600_000_000_000,
      device, events: events(1), focus: { x: 1 },
    })
    await t.blobs.put('projects/p1/reports/old.json.gz', blob)
    await t.db
      .insertInto('feedback_items')
      .values({
        id: 'old', project_id: 'p1', client_report_id: 'c-old', reporter_id: userId, note: 'old note',
        url: 'https://shop.example.com/x', captured_at: 1_600_000_000_000, release: null,
        blob_key: 'projects/p1/reports/old.json.gz', created_at: 1,
      })
      .execute()
    await t.db
      .insertInto('feedback_comments')
      .values({
        id: 'old', item_id: 'old', author_kind: 'user', author_user_id: userId, author_label: 'Dev', body: 'old note', created_at: 1,
        kind: 'report', report_blob_key: 'projects/p1/reports/old.json.gz', capture_count: 0, page_url: 'https://shop.example.com/x',
        captured_at: 1_600_000_000_000, release: null, client_report_id: 'c-old',
      })
      .execute()
    const res = await get('/p1/feedback/old')
    assert.equal(res.status, 200)
    const text = await res.text()
    assert.ok(!text.includes('events'))
    const body = JSON.parse(text) as Detail
    assert.equal(body.note, 'old note')
    const c0 = body.comments[0]!
    assert.equal(c0.kind, 'report')
    assert.equal(c0.report.legacy, true)
    assert.deepEqual(c0.report.captures, [])
    assert.equal(c0.report.url, 'https://shop.example.com/x')
    assert.deepEqual(c0.report.device, device)
    assert.equal((await get('/p1/feedback/old/comments/old/captures/1/events')).status, 404)
  })

  it('keeps plain agent and user comments in their shape next to report comments', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const repo = createFeedbackRepo(s.t.db)
    const user = await repo.addComment('p1', id, { kind: 'user', userId: s.userId, label: 'Dev' }, 'hello')
    const agent = await repo.addComment('p1', id, { kind: 'agent', userId: s.userId, label: 'Agent X' }, 'ok')
    const body = (await (await s.get(`/p1/feedback/${id}`)).json()) as Detail
    assert.deepEqual(body.comments.slice(1), [
      { id: user!.id, kind: 'comment', authorKind: 'user', authorLabel: 'Dev', body: 'hello', createdAt: user!.createdAt, attachments: [], question: null, options: null, summary: null, agent: null, model: null },
      { id: agent!.id, kind: 'comment', authorKind: 'agent', authorLabel: 'Agent X', body: 'ok', createdAt: agent!.createdAt, attachments: [], question: null, options: null, summary: null, agent: null, model: null },
    ])
  })

  it('returns an agent’s reply fields, and ignores them from a person: sending an option approves nothing', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const repo = createFeedbackRepo(s.t.db)
    await repo.addComment('p1', id, { kind: 'agent', userId: s.userId, label: 'Agent X' }, 'Merge?', [], { title: 'Merging', question: 'Merge it?', options: [{ label: 'Approve and merge' }, { label: 'Not yet' }] })
    const before = (await (await s.get(`/p1/feedback/${id}`)).json()) as Detail
    const options = [{ label: 'Approve and merge' }, { label: 'Not yet' }]
    assert.equal(before.title, 'Merging')
    assert.deepEqual([before.comments.at(-1)!.question, before.comments.at(-1)!.options], ['Merge it?', options])

    const posted = await s.t.app.request(`/api/projects/p1/feedback/${id}/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: s.member.cookie, origin: s.t.config.publicUrl },
      body: JSON.stringify({ body: 'Approve and merge', question: 'x?', title: 'Mine', options: [{ label: 'x' }, { label: 'y' }] }),
    })
    assert.equal(posted.status, 201)
    const list = (await (await s.get(`/p1/feedback/${id}/comments`)).json()) as { comments: { body: string; authorKind: string; options: unknown }[] }
    assert.deepEqual(
      list.comments.slice(1).map((c) => [c.authorKind, c.body, c.options]),
      [['agent', 'Merge?', options], ['user', 'Approve and merge', null]],
    )
    const after = (await (await s.get(`/p1/feedback/${id}`)).json()) as { status: string; approval: unknown }
    assert.equal(after.status, 'new')
    assert.equal(after.approval, null)
  })

  it('answers 200 with report null and reportUnavailable when a blob is missing, keeping the other comments', async () => {
    const s = await setup()
    const { t, get } = s
    const id = await s.upload(payload())
    const extra = await followUp(s, id)
    const plain = await createFeedbackRepo(t.db).addComment('p1', id, { kind: 'user', userId: s.userId, label: 'Dev' }, 'still here')
    const row = await t.db.selectFrom('feedback_comments').select('report_blob_key').where('id', '=', id).executeTakeFirstOrThrow()
    await t.blobs.delete(row.report_blob_key!)
    const errors = console.error
    console.error = () => {}
    let res: Response
    try {
      res = await get(`/p1/feedback/${id}`)
    } finally {
      console.error = errors
    }
    assert.equal(res.status, 200)
    const body = (await res.json()) as Detail
    assert.equal(body.comments.length, 3)
    assert.equal(body.comments[0]!.report, null)
    assert.equal(body.comments[0]!.reportUnavailable, true)
    assert.equal(body.comments[0]!.kind, 'report')
    assert.equal(body.comments[1]!.id, extra.id)
    assert.equal(body.comments[1]!.report.captures.length, 1)
    assert.equal(body.comments[1]!.reportUnavailable, undefined)
    assert.equal(body.comments[2]!.id, plain!.id)
    assert.equal(body.comments[2]!.body, 'still here')
  })

  it('404s for non-members, other projects, unknown items, unknown projects; 401 without session', async () => {
    const { t, upload, get } = await setup()
    const id = await upload(payload())
    const other = await signIn(t, { email: 'other@example.com', name: 'Other' })
    assert.equal((await get(`/p1/feedback/${id}`, other.cookie)).status, 404)
    assert.equal((await get(`/p2/feedback/${id}`)).status, 404)
    assert.equal((await get('/p1/feedback/nope')).status, 404)
    assert.equal((await get(`/nope/feedback/${id}`)).status, 404)
    assert.deepEqual(await (await get('/p1/feedback/nope')).json(), { error: 'not_found' })
    assert.equal((await get(`/p1/feedback/${id}`, null)).status, 401)
    assert.equal((await get(`/p1/feedback/${id}/comments/${id}/captures/1/events`, other.cookie)).status, 404)
  })

  it('is typed on the hc client', () => {
    const client = hc<AppType>('http://localhost')
    assert.equal(typeof client.api.projects[':id'].feedback[':itemId'].$get, 'function')
    assert.equal(typeof client.api.projects[':id'].feedback[':itemId'].comments[':commentId'].captures[':n'].events.$get, 'function')
  })
})

describe('GET /api/projects/:id/feedback/:itemId/comments/:commentId/captures/:n/events', () => {
  it("returns exactly that capture's events, immutable, for the original (comment id = item id)", async () => {
    const { upload, get } = await setup()
    const id = await upload(payload())
    const res = await get(`/p1/feedback/${id}/comments/${id}/captures/2/events`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable')
    assert.deepEqual(await res.json(), events(2))
  })

  it("serves the follow-up comment's own capture 1, different from the original's", async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const extra = await followUp(s, id)
    const orig = await (await s.get(`/p1/feedback/${id}/comments/${id}/captures/1/events`)).json()
    const res = await s.get(`/p1/feedback/${id}/comments/${extra.id}/captures/1/events`)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable')
    const next = await res.json()
    assert.deepEqual(next, events(7))
    assert.notDeepEqual(next, orig)
    assert.equal((await s.get(`/p1/feedback/${id}/comments/${extra.id}/captures/2/events`)).status, 404)
  })

  it('404s for unknown or invalid capture numbers', async () => {
    const { upload, get } = await setup()
    const id = await upload(payload())
    for (const n of ['3', '0', '11', '-1', '1.5', 'abc']) {
      assert.equal((await get(`/p1/feedback/${id}/comments/${id}/captures/${n}/events`)).status, 404, n)
    }
  })

  it('404s for unknown, plain, foreign comments, a missing blob, non-members and the removed per-item route', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const id2 = await s.upload(payload())
    const extra2 = await followUp(s, id2)
    const plain = await createFeedbackRepo(s.t.db).addComment('p1', id, { kind: 'user', userId: s.userId, label: 'Dev' }, 'hi')
    const other = await signIn(s.t, { email: 'other@example.com', name: 'Other' })
    const url = (item: string, comment: string, n = 1) => `/p1/feedback/${item}/comments/${comment}/captures/${n}/events`
    assert.equal((await s.get(url(id, 'nope'))).status, 404)
    assert.equal((await s.get(url(id, plain!.id))).status, 404)
    assert.equal((await s.get(url(id, extra2.id))).status, 404, 'comment of another item')
    assert.equal((await s.get(url(id2, id))).status, 404, 'original of another item')
    assert.equal((await s.get(url('nope', id))).status, 404)
    assert.equal((await s.get(url(id, id), other.cookie)).status, 404)
    assert.equal((await s.get(url(id, id), null)).status, 401)
    assert.equal((await s.get(`/p2/feedback/${id}/comments/${id}/captures/1/events`)).status, 404)
    assert.deepEqual(await (await s.get(url(id, 'nope'))).json(), { error: 'not_found' })
    assert.equal((await s.get(`/p1/feedback/${id}/captures/1/events`)).status, 404, 'old route is gone')
    const row = await s.t.db.selectFrom('feedback_comments').select('report_blob_key').where('id', '=', extra2.id).executeTakeFirstOrThrow()
    await s.t.blobs.delete(row.report_blob_key!)
    const errors = console.error
    console.error = () => {}
    try {
      assert.equal((await s.get(url(id2, extra2.id))).status, 404)
    } finally {
      console.error = errors
    }
  })
})

describe('report store cache', () => {
  it('stays within its byte bound and evicts the oldest', async () => {
    const { t, upload, userId } = await setup()
    const ids: string[] = []
    for (let i = 0; i < 4; i++) ids.push(await upload(payload()))
    let reads = 0
    const get = t.blobs.get
    const blobs = { ...t.blobs, get: (key: string) => (reads++, get(key)) }
    const size = JSON.stringify(payload()).length
    const store = createReportStore({ blobs }, { maxCacheBytes: Math.round(size * 2.5) })
    const item = (id: string) => ({ id, blobKey: `projects/p1/reports/${id}.json.gz` })
    void userId

    await store.loadReport(item(ids[0]!))
    await store.loadReport(item(ids[0]!))
    assert.equal(reads, 1)
    for (const id of ids.slice(1)) await store.loadReport(item(id))
    assert.equal(reads, 4)
    assert.ok(store.stats().bytes <= Math.round(size * 2.5))
    assert.ok(store.stats().entries < 4)
    await store.loadReport(item(ids[3]!))
    assert.equal(reads, 4, 'newest still cached')
    await store.loadReport(item(ids[0]!))
    assert.equal(reads, 5, 'oldest was evicted')
  })
})

describe('PATCH /api/projects/:id/feedback/:itemId', () => {
  async function patchStatus(t: Awaited<ReturnType<typeof setup>>, cookie: string, path: string, body: unknown) {
    return t.t.app.request(`/api/projects${path}`, {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  }

  it('lets a member change the status, reflected in the detail, its ETag and the list', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const before = await s.get(`/p1/feedback/${id}`)
    const etag = before.headers.get('etag')
    const res = await patchStatus(s, s.member.cookie, `/p1/feedback/${id}`, { status: 'in_progress' })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { status: 'in_progress' })
    const after = await s.get(`/p1/feedback/${id}`, undefined, { 'if-none-match': etag! })
    assert.equal(after.status, 200)
    assert.notEqual(after.headers.get('etag'), etag)
    assert.equal(((await after.json()) as { status: string }).status, 'in_progress')
    const list = (await (await s.get('/p1/feedback')).json()) as { items: { status: string }[] }
    assert.equal(list.items[0]!.status, 'in_progress')
  })

  it('rejects an unknown status with 400 and leaves it unchanged', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    for (const body of [{ status: 'archived' }, {}, { status: 3 }]) {
      assert.equal((await patchStatus(s, s.member.cookie, `/p1/feedback/${id}`, body)).status, 400)
    }
    const row = await s.t.db.selectFrom('feedback_items').select('status').where('id', '=', id).executeTakeFirstOrThrow()
    assert.equal(row.status, 'new')
  })

  it('answers 404 for a non-member, an unknown item and an item of another project', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const other = await signIn(s.t, { email: 'other@example.com', name: 'Other' })
    assert.equal((await patchStatus(s, other.cookie, `/p1/feedback/${id}`, { status: 'done' })).status, 404)
    assert.equal((await patchStatus(s, s.member.cookie, '/p1/feedback/nope', { status: 'done' })).status, 404)
    assert.equal((await patchStatus(s, s.member.cookie, `/p2/feedback/${id}`, { status: 'done' })).status, 404)
    const row = await s.t.db.selectFrom('feedback_items').select('status').where('id', '=', id).executeTakeFirstOrThrow()
    assert.equal(row.status, 'new')
  })

  it('is visible to the typed client', async () => {
    const s = await setup()
    const client = hc<AppType>('http://localhost', { fetch: s.t.app.request.bind(s.t.app) as typeof fetch })
    assert.equal(typeof client.api.projects[':id'].feedback[':itemId'].$patch, 'function')
  })
})

describe('feedback repo setStatus', () => {
  it('validates the status and reports unknown items', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const repo = createFeedbackRepo(s.t.db)
    assert.equal(await repo.setStatus('p1', id, 'done', { kind: 'user', label: 'Uma' }), true)
    assert.equal(await repo.setStatus('p1', 'nope', 'done', { kind: 'user', label: 'Uma' }), false)
    assert.equal(await repo.setStatus('p2', id, 'done', { kind: 'user', label: 'Uma' }), false)
    await assert.rejects(repo.setStatus('p1', id, 'archived' as never, { kind: 'user', label: 'Uma' }), /Invalid feedback status/)
    const row = await s.t.db.selectFrom('feedback_items').select('status').where('id', '=', id).executeTakeFirstOrThrow()
    assert.equal(row.status, 'done')
  })
})

describe('collaboration routes', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])
  const send = (s: Awaited<ReturnType<typeof setup>>, method: string, path: string, cookie: string | null, body?: unknown, headers: Record<string, string> = {}) =>
    s.t.app.request(`/api/projects${path}`, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  const agentComment = async (s: Awaited<ReturnType<typeof setup>>, id: string) => {
    const repo = createFeedbackRepo(s.t.db)
    const key = `attachments/${id}/a1`
    await s.t.blobs.put(key, PNG)
    const att = await repo.createAttachment({ itemId: id, grantId: 'g1', blobKey: key, contentType: 'image/png', size: PNG.length })
    const comment = await repo.addComment('p1', id, { kind: 'agent', userId: s.userId, label: 'Agent X' }, 'see [img1]', [att.id])
    return { att, comment: comment! }
  }

  it('lets a member post and list comments; rejects empty and oversize bodies', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const res = await send(s, 'POST', `/p1/feedback/${id}/comments`, s.member.cookie, { body: 'Which button?' })
    assert.equal(res.status, 201)
    const posted = (await res.json()) as { authorKind: string; authorLabel: string; body: string }
    assert.equal(posted.authorKind, 'user')
    assert.equal(posted.authorLabel, 'Dev')
    for (const body of ['', '   ', 'x'.repeat(4001), 5]) {
      assert.equal((await send(s, 'POST', `/p1/feedback/${id}/comments`, s.member.cookie, { body })).status, 400)
    }
    assert.equal((await send(s, 'POST', `/p1/feedback/${id}/comments`, s.member.cookie, { body: 'x'.repeat(4000) })).status, 201)
    const list = (await (await send(s, 'GET', `/p1/feedback/${id}/comments`, s.member.cookie)).json()) as { comments: { id: string; body: string }[] }
    assert.equal(list.comments.length, 3) // the original report comes first, then the two posted
    assert.equal(list.comments[0]!.id, id)
    assert.equal(list.comments[1]!.body, 'Which button?')
  })

  it('404s for non-members and 401s without a session or with an MCP token', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const { att } = await agentComment(s, id)
    const other = await signIn(s.t, { email: 'other@example.com', name: 'Other' })
    assert.equal((await send(s, 'GET', `/p1/feedback/${id}/comments`, other.cookie)).status, 404)
    assert.equal((await send(s, 'POST', `/p1/feedback/${id}/comments`, other.cookie, { body: 'hi' })).status, 404)
    assert.equal((await send(s, 'GET', `/p1/feedback/${id}/attachments/${att.id}`, other.cookie)).status, 404)
    assert.equal((await send(s, 'POST', `/p1/feedback/${id}/approve`, other.cookie)).status, 404)
    assert.equal((await send(s, 'POST', `/p1/feedback/nope/comments`, s.member.cookie, { body: 'hi' })).status, 404)
    assert.equal((await send(s, 'GET', `/p1/feedback/${id}/comments`, null)).status, 401)
    assert.equal((await send(s, 'POST', `/p1/feedback/${id}/approve`, null, undefined, { authorization: 'Bearer mcp_token' })).status, 401)
    assert.equal((await send(s, 'POST', `/p1/feedback/${id}/comments`, null, { body: 'hi' }, { authorization: 'Bearer mcp_token' })).status, 401)
    const row = await s.t.db.selectFrom('feedback_items').select('status').where('id', '=', id).executeTakeFirstOrThrow()
    assert.equal(row.status, 'new')
  })

  it('stores a member’s image and links it to their comment', async () => {
    const s = await setup()
    const SIGNED = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1])
    const id = await s.upload(payload())
    const put = (bytes: Uint8Array, type = 'image/png', cookie: string | null = s.member.cookie, item = id) =>
      s.t.app.request(`/api/projects/p1/feedback/${item}/attachments`, {
        method: 'POST',
        headers: { ...(cookie ? { cookie } : {}), 'content-type': type },
        body: new Uint8Array(bytes),
      })
    const res = await put(SIGNED)
    assert.equal(res.status, 201)
    const up = (await res.json()) as { id: string; contentType: string }
    assert.equal(up.contentType, 'image/png')

    const bytesOf = (text: string) => new TextEncoder().encode(text)
    for (const [bytes, type] of [
      [bytesOf('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'), 'image/svg+xml'],
      [bytesOf('<!doctype html><script>alert(1)</script>'), 'image/png'],
      [SIGNED, 'text/plain'],
      [SIGNED, 'application/octet-stream'],
    ] as const) {
      assert.equal((await put(bytes, type)).status, 415, type)
    }
    const big = new Uint8Array(2 * 1024 * 1024 + 1)
    big.set(SIGNED)
    assert.equal((await put(big)).status, 413)
    const other = await signIn(s.t, { email: 'other@example.com', name: 'Other' })
    assert.equal((await put(SIGNED, 'image/png', other.cookie)).status, 404)
    assert.equal((await put(SIGNED, 'image/png', null)).status, 401)

    // Another request's upload, an agent's and more than four are refused, and nothing is written.
    const elsewhere = ((await (await put(SIGNED, 'image/png', s.member.cookie, await s.upload(payload()))).json()) as { id: string }).id
    const agents = await createFeedbackRepo(s.t.db).createAttachment({ itemId: id, grantId: 'g1', blobKey: 'k', contentType: 'image/png', size: 3 })
    const comment = (attachmentIds: string[]) => send(s, 'POST', `/p1/feedback/${id}/comments`, s.member.cookie, { body: 'see [img1]', attachmentIds })
    for (const ids of [[elsewhere], [agents.id], ['nope'], [up.id, agents.id]]) assert.equal((await comment(ids)).status, 400, ids.join())
    assert.equal((await comment(['a', 'b', 'c', 'd', 'e'])).status, 400)

    const posted = await comment([up.id])
    assert.equal(posted.status, 201)
    assert.deepEqual(((await posted.json()) as Comment).attachments, [{ id: up.id, n: 1, contentType: 'image/png' }])
    const served = await send(s, 'GET', `/p1/feedback/${id}/attachments/${up.id}`, s.member.cookie)
    assert.equal(served.headers.get('x-content-type-options'), 'nosniff')
    assert.deepEqual(new Uint8Array(await served.arrayBuffer()), SIGNED)
    assert.equal((await comment([up.id])).status, 400)
  })

  it('serves an attachment with the stored type and safe headers; 404 for unreferenced or foreign ones', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const id2 = await s.upload(payload())
    const { att } = await agentComment(s, id)
    const res = await send(s, 'GET', `/p1/feedback/${id}/attachments/${att.id}`, s.member.cookie)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), 'image/png')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.match(res.headers.get('cache-control') ?? '', /^private, max-age=\d+, immutable$/)
    assert.deepEqual(new Uint8Array(await res.arrayBuffer()), PNG)
    assert.equal((await send(s, 'GET', `/p1/feedback/${id2}/attachments/${att.id}`, s.member.cookie)).status, 404)
    const orphan = await createFeedbackRepo(s.t.db).createAttachment({ itemId: id, grantId: 'g1', blobKey: `attachments/${id}/o`, contentType: 'image/png', size: 1 })
    await s.t.blobs.put(orphan.blobKey, PNG)
    assert.equal((await send(s, 'GET', `/p1/feedback/${id}/attachments/${orphan.id}`, s.member.cookie)).status, 404)
    assert.equal((await send(s, 'GET', `/p1/feedback/${id}/attachments/nope`, s.member.cookie)).status, 404)
  })

  it('includes thread, preview and approval in the detail', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const { att, comment } = await agentComment(s, id)
    await createFeedbackRepo(s.t.db).setPreviewUrl('p1', id, 'https://x.trycloudflare.com', null, { kind: 'agent', label: 'Claude' })
    let body = (await (await s.get(`/p1/feedback/${id}`)).json()) as Record<string, any>
    assert.equal(body.approval, null)
    assert.equal(body.previewUrl, 'https://x.trycloudflare.com')
    assert.equal(typeof body.updatedAt, 'number')
    assert.equal(body.comments[0].id, id) // the original report comment leads the thread
    assert.deepEqual(body.comments.slice(1), [
      { id: comment.id, kind: 'comment', authorKind: 'agent', authorLabel: 'Agent X', body: 'see [img1]', createdAt: comment.createdAt, attachments: [{ id: att.id, n: 1, contentType: 'image/png' }], question: null, options: null, summary: null, agent: null, model: null },
    ])
    assert.equal((await send(s, 'POST', `/p1/feedback/${id}/approve`, s.member.cookie)).status, 200)
    body = (await (await s.get(`/p1/feedback/${id}`)).json()) as Record<string, any>
    assert.equal(body.status, 'approved')
    assert.equal(body.approval.by, 'Dev')
    assert.equal(typeof body.approval.at, 'number')
  })

  it('approves for a member, 409 for an invalid status, rejects PATCH approved, and withdrawal clears the record', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const res = await send(s, 'POST', `/p1/feedback/${id}/approve`, s.member.cookie)
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { status: 'approved' })
    const row = () => s.t.db.selectFrom('feedback_items').select(['status', 'approved_by', 'approved_at']).where('id', '=', id).executeTakeFirstOrThrow()
    assert.equal((await row()).approved_by, s.userId)
    const again = await send(s, 'POST', `/p1/feedback/${id}/approve`, s.member.cookie)
    assert.equal(again.status, 409)
    assert.deepEqual(await again.json(), { error: 'invalid_status' })
    assert.equal((await send(s, 'PATCH', `/p1/feedback/${id}`, s.member.cookie, { status: 'approved' })).status, 400)
    assert.equal((await send(s, 'PATCH', `/p1/feedback/${id}`, s.member.cookie, { status: 'in_progress' })).status, 200)
    const after = await row()
    assert.equal(after.status, 'in_progress')
    assert.equal(after.approved_by, null)
    assert.equal(after.approved_at, null)
  })
})

describe('deployment in the console API', () => {
  it('is given for Done requests with a release model, and changes the ETag when a value does', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const repo = createDeploymentRepo(s.t.db)
    const feedback = createFeedbackRepo(s.t.db)
    const actor = { kind: 'agent' as const, label: 'Runner' }
    const detail = async (etag?: string) => s.get(`/p1/feedback/${id}`, undefined, etag ? { 'if-none-match': etag } : {})
    const listed = async () => ((await (await s.get('/p1/feedback')).json()) as { items: { deployment: unknown }[] }).items[0]!.deployment
    const shown = async () => ((await (await detail()).json()) as { deployment: unknown }).deployment

    await repo.recordMerge(id, 'a'.repeat(40))
    assert.equal(await shown(), null)
    await feedback.setStatus('p1', id, 'done', actor)
    assert.equal(await shown(), null, 'no release model yet')
    assert.equal(await listed(), null)

    await repo.set(id, { release: 'github_release' })
    const none = { release: 'github_release', devLive: false, productionLive: false }
    assert.deepEqual(await shown(), none)
    assert.deepEqual(await listed(), none)
    const etag = (await detail()).headers.get('etag')!
    assert.equal((await detail(etag)).status, 304)

    await repo.set(id, { release: 'github_release', devLive: true })
    assert.equal((await detail(etag)).status, 200)
    assert.deepEqual(await listed(), { ...none, devLive: true })

    await feedback.setStatus('p1', id, 'in_progress', actor)
    assert.equal(await shown(), null)
    assert.equal(await listed(), null)
  })
})

describe('agent activity in the console API', () => {
  async function withClock() {
    let clock = Date.now()
    const s = await setup(() => clock)
    return { ...s, advance: (ms: number) => (clock += ms), now: () => clock }
  }
  const report = (s: { t: { db: Parameters<typeof createActivityRepo>[0] }; now: () => number }, id: string, state: 'thinking' | 'waiting', detail?: string) =>
    createActivityRepo(s.t.db, { now: s.now }).report('p1', id, state, detail)
  type Detail = { activity: { state: string; detail: string | null; since: number; heartbeatAt: number; stale: boolean } | null }

  it('has null activity when there is no row', async () => {
    const s = await withClock()
    const id = await s.upload(payload())
    assert.equal(((await (await s.get(`/p1/feedback/${id}`)).json()) as Detail).activity, null)
  })

  it('serves fresh activity, then stale after 60 s, with a changing ETag', async () => {
    const s = await withClock()
    const id = await s.upload(payload())
    const idle = await s.get(`/p1/feedback/${id}`)
    await report(s, id, 'thinking', 'Reading the page')
    const since = s.now()
    const fresh = await s.get(`/p1/feedback/${id}`, undefined, { 'if-none-match': idle.headers.get('etag')! })
    assert.equal(fresh.status, 200)
    assert.deepEqual(((await fresh.json()) as Detail).activity, { state: 'thinking', detail: 'Reading the page', since, heartbeatAt: since, stale: false })
    const freshEtag = fresh.headers.get('etag')!
    assert.notEqual(freshEtag, idle.headers.get('etag'))
    s.advance(60_000)
    assert.equal((await s.get(`/p1/feedback/${id}`, undefined, { 'if-none-match': freshEtag })).status, 304)
    s.advance(1)
    const stale = await s.get(`/p1/feedback/${id}`, undefined, { 'if-none-match': freshEtag })
    assert.equal(stale.status, 200)
    assert.notEqual(stale.headers.get('etag'), freshEtag)
    assert.equal(((await stale.json()) as Detail).activity?.stale, true)
  })

  it('shows no activity once the request is done or dismissed', async () => {
    const s = await withClock()
    const id = await s.upload(payload())
    await report(s, id, 'waiting')
    for (const status of ['done', 'dismissed']) {
      await s.t.db.updateTable('feedback_items').set({ status }).where('id', '=', id).execute()
      assert.equal(((await (await s.get(`/p1/feedback/${id}`)).json()) as Detail).activity, null, status)
      const list = (await (await s.get('/p1/feedback')).json()) as { items: { activity: unknown }[] }
      assert.equal(list.items[0]!.activity, null, status)
    }
  })

  it('adds compact activity to the list in one pass', async () => {
    const s = await withClock()
    const a = await s.upload(payload())
    const b = await s.upload(payload())
    await report(s, a, 'thinking', 'secret detail not for the list')
    s.advance(61_000)
    await report(s, b, 'waiting')
    const text = await (await s.get('/p1/feedback')).text()
    assert.ok(!text.includes('secret detail'))
    const items = (JSON.parse(text) as { items: { id: string; activity: { state: string; stale: boolean } | null }[] }).items
    assert.deepEqual(items.find((i) => i.id === a)!.activity, { state: 'thinking', stale: true })
    assert.deepEqual(items.find((i) => i.id === b)!.activity, { state: 'waiting', stale: false })
  })

  it('does not leak activity to non-members', async () => {
    const s = await withClock()
    const id = await s.upload(payload())
    await report(s, id, 'thinking')
    const other = await signIn(s.t, { email: 'other@example.com', name: 'Other' })
    assert.equal((await s.get(`/p1/feedback/${id}`, other.cookie)).status, 404)
    assert.equal((await s.get('/p1/feedback', other.cookie)).status, 404)
  })
})

describe('usage limits in the console API', () => {
  const until = Date.now() + 3600_000
  async function start() {
    let clock = Date.now()
    const s = await setup(() => clock)
    const admin = await signIn(s.t, { email: 'admin@example.com', name: 'Root' })
    const id = await s.upload(payload())
    const send = (method: string, path: string, cookie: string, body?: unknown) =>
      s.t.app.request(`/api/projects${path}`, {
        method,
        headers: { cookie, origin: 'http://localhost:5173', ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    const repo = createActivityRepo(s.t.db, { now: () => clock })
    const held = () => repo.report('p1', id, 'held', 'd', { reason: 'weekly', until })
    return { ...s, admin, id, send, repo, held, advance: (ms: number) => (clock += ms) }
  }

  it('lets only an admin read and change the settings', async () => {
    const s = await start()
    assert.equal((await s.send('GET', '/p1/agent', s.member.cookie)).status, 403)
    assert.equal((await s.send('PATCH', '/p1/agent', s.member.cookie, { fiveHourMark: 90 })).status, 403)
    assert.equal((await s.send('GET', '/nope/agent', s.admin.cookie)).status, 404)
    const read = async () => (await (await s.send('GET', '/p1/agent', s.admin.cookie)).json()) as unknown
    assert.deepEqual(await read(), { settings: { fiveHourMark: 60, aheadOfPace: 15 }, usage: null, go: null })
    for (const body of [{ fiveHourMark: 0 }, { fiveHourMark: 101 }, { fiveHourMark: 1.5 }, { aheadOfPace: -1 }, { aheadOfPace: 101 }]) {
      assert.equal((await s.send('PATCH', '/p1/agent', s.admin.cookie, body)).status, 400, JSON.stringify(body))
    }
    assert.equal((await s.send('PATCH', '/p1/agent', s.admin.cookie, { aheadOfPace: 0 })).status, 200)
    assert.equal((await s.send('PATCH', '/p1/agent', s.admin.cookie, { fiveHourMark: 100 })).status, 200)
    assert.deepEqual(await read(), { settings: { fiveHourMark: 100, aheadOfPace: 0 }, usage: null, go: null })
  })

  it('returns the hold with the detail and the list, and runs it anyway for an admin only', async () => {
    const s = await start()
    const run = (cookie: string, item = s.id) => s.send('POST', `/p1/feedback/${item}/run-anyway`, cookie)
    assert.equal((await run(s.admin.cookie)).status, 409)
    await s.held()
    const detail = async () => ((await (await s.get(`/p1/feedback/${s.id}`)).json()) as { activity: Record<string, unknown>; updatedAt: number })
    const before = await detail()
    assert.deepEqual([before.activity.holdReason, before.activity.holdUntil, before.activity.runAnyway], ['weekly', until, false])
    const list = (await (await s.get('/p1/feedback')).json()) as { items: { activity: unknown }[] }
    assert.deepEqual(list.items[0]!.activity, { state: 'held', stale: false, holdReason: 'weekly', holdUntil: until, runAnyway: false })

    assert.equal((await run(s.member.cookie)).status, 403)
    assert.equal((await detail()).activity.runAnyway, false)
    assert.equal((await run(s.admin.cookie, 'nope')).status, 404)
    assert.equal((await run(s.admin.cookie)).status, 204)
    const after = await detail()
    assert.equal(after.activity.runAnyway, true)
    assert.equal(after.updatedAt, before.updatedAt)

    // A new state uses the pass up.
    await s.repo.report('p1', s.id, 'thinking')
    assert.equal((await run(s.admin.cookie)).status, 409)
    await s.held()
    assert.equal((await detail()).activity.runAnyway, false)
    s.advance(61_000)
    assert.equal((await run(s.admin.cookie)).status, 409)
    await s.held()
    await s.t.db.updateTable('feedback_items').set({ status: 'done' }).where('id', '=', s.id).execute()
    assert.equal((await run(s.admin.cookie)).status, 409)
  })

  it('lets an admin continue a request of a project on Go with Claude, once, with a comment', async () => {
    const s = await start()
    const press = (cookie: string) => s.send('POST', `/p1/feedback/${s.id}/continue-with-claude`, cookie)
    const detail = async (cookie: string) =>
      (await (await s.send('GET', `/p1/feedback/${s.id}`, cookie)).json()) as { claude: string | null; comments: { body: string; authorKind: string }[] }
    assert.equal((await detail(s.admin.cookie)).claude, 'offered')
    assert.equal((await detail(s.member.cookie)).claude, null)
    assert.equal((await press(s.member.cookie)).status, 403)

    // Without a Go key the runner uses Claude already.
    await createAgentRepo(s.t.db).setGo('p1', { key: 'missing', usage: null })
    assert.equal((await detail(s.admin.cookie)).claude, null)
    assert.equal((await press(s.admin.cookie)).status, 409)
    await createAgentRepo(s.t.db).setGo('p1', { key: 'ok', usage: null })

    await s.t.db.updateTable('projects').set({ provider: 'claude' }).where('id', '=', 'p1').execute()
    assert.equal((await press(s.admin.cookie)).status, 409)
    await s.t.db.updateTable('projects').set({ provider: 'opencode_go' }).where('id', '=', 'p1').execute()
    await s.t.db.updateTable('feedback_items').set({ status: 'approved' }).where('id', '=', s.id).execute()
    assert.equal((await press(s.admin.cookie)).status, 409)
    await s.t.db.updateTable('feedback_items').set({ status: 'in_progress' }).where('id', '=', s.id).execute()

    assert.equal((await press(s.admin.cookie)).status, 204)
    const after = await detail(s.admin.cookie)
    assert.equal(after.claude, 'on')
    assert.equal((await detail(s.member.cookie)).claude, 'on')
    assert.deepEqual(after.comments.filter((c) => c.body === 'Continue with Claude.').map((c) => c.authorKind), ['user'])
    assert.equal((await press(s.admin.cookie)).status, 409)
    assert.deepEqual(await createAgentRepo(s.t.db).claudeItems('p1'), [s.id])
  })

  it('does not run anything anyway while agent work is paused, and a pause takes back a pass', async () => {
    const s = await start()
    const run = () => s.send('POST', `/p1/feedback/${s.id}/run-anyway`, s.admin.cookie)
    const paused = (on: boolean) => s.t.app.request('/api/agent', { method: 'PUT', headers: { cookie: s.admin.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ paused: on }) })
    const activity = async () => ((await (await s.get(`/p1/feedback/${s.id}`)).json()) as { activity: Record<string, unknown> }).activity
    await s.held()
    assert.equal((await run()).status, 204)
    await paused(true)
    const refused = await run()
    assert.equal(refused.status, 409)
    assert.deepEqual(await refused.json(), { error: 'paused' })
    await s.repo.report('p1', s.id, 'held', 'd', { reason: 'paused', until: null })
    const a = await activity()
    assert.deepEqual([a.holdReason, a.holdUntil, a.runAnyway], ['paused', null, false])
    assert.deepEqual(await s.repo.passes('p1'), [])
    // Resumed, but the runner still reports the pause: there is no limit to run past.
    await paused(false)
    assert.equal((await run()).status, 409)
  })
})

describe('POST /:id/feedback/:itemId/preview-token', () => {
  const PREVIEW = 'https://abc.trycloudflare.com'
  const mint = (s: Awaited<ReturnType<typeof setup>>, itemId: string, cookie: string | null = s.member.cookie, headers: Record<string, string> = {}) =>
    s.t.app.request(`/api/projects/p1/feedback/${itemId}/preview-token`, { method: 'POST', headers: { ...(cookie ? { cookie } : {}), ...headers } })
  const withPreview = async (s: Awaited<ReturnType<typeof setup>>, previewUrl: string | null) => {
    const id = await s.upload(payload())
    await createFeedbackRepo(s.t.db).setPreviewUrl('p1', id, previewUrl, null, { kind: 'agent', label: 'Claude' })
    return id
  }

  it('answers the preview URL with the token as a fragment, no-store, and the token round-trips', async () => {
    const s = await setup()
    const id = await withPreview(s, PREVIEW)
    const before = Date.now()
    const res = await mint(s, id)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    const body = (await res.json()) as { url: string; expiresAt: number }
    assert.deepEqual(Object.keys(body).sort(), ['expiresAt', 'url'])
    const m = /^https:\/\/abc\.trycloudflare\.com\/#nooted=(nt_[A-Za-z0-9_-]+)$/.exec(body.url)
    assert.ok(m)
    assert.ok(body.expiresAt >= before + 4 * 60 * 60 * 1000 && body.expiresAt <= Date.now() + 4 * 60 * 60 * 1000)
    const details = await s.t.app.request('/api/sdk/token', { headers: { authorization: `Bearer ${m![1]}`, origin: PREVIEW } })
    assert.equal(details.status, 200)
    assert.deepEqual(await details.json(), { expiresAt: body.expiresAt, user: { name: 'Dev', email: 'dev@example.com' } })
  })

  it('strips a stored fragment and keeps path and query', async () => {
    const s = await setup()
    const id = await withPreview(s, `${PREVIEW}/app?x=1#old`)
    const body = (await (await mint(s, id)).json()) as { url: string }
    assert.match(body.url, /^https:\/\/abc\.trycloudflare\.com\/app\?x=1#nooted=nt_/)
    assert.equal(body.url.split('#').length, 2)
  })

  it('a second call replaces the first token', async () => {
    const s = await setup()
    const id = await withPreview(s, PREVIEW)
    const tokenOf = async () => ((await (await mint(s, id)).json()) as { url: string }).url.split('#nooted=')[1]!
    const first = await tokenOf()
    const second = await tokenOf()
    const check = (token: string) => s.t.app.request('/api/sdk/token', { headers: { authorization: `Bearer ${token}`, origin: PREVIEW } })
    assert.equal((await check(first)).status, 401)
    assert.equal((await check(second)).status, 200)
  })

  it('409 no_preview without a preview URL or with an http one', async () => {
    const s = await setup()
    for (const url of [null, 'http://abc.trycloudflare.com']) {
      const id = await withPreview(s, url)
      const res = await mint(s, id)
      assert.equal(res.status, 409)
      assert.deepEqual(await res.json(), { error: 'no_preview' })
    }
    assert.equal((await s.t.db.selectFrom('upload_tokens').selectAll().where('item_id', 'is not', null).execute()).length, 0)
  })

  it('409 preview_connecting while connecting; allowed when ready, unreachable or unset; detail shows previewStatus', async () => {
    const s = await setup()
    const id = await withPreview(s, PREVIEW)
    const repo = createFeedbackRepo(s.t.db)
    const detail = async () => ((await (await s.get(`/p1/feedback/${id}`)).json()) as { previewStatus: unknown }).previewStatus
    assert.equal(await detail(), null)
    await repo.setPreviewUrl('p1', id, PREVIEW, 'connecting', { kind: 'agent', label: 'Claude' })
    assert.equal(await detail(), 'connecting')
    const res = await mint(s, id)
    assert.equal(res.status, 409)
    assert.deepEqual(await res.json(), { error: 'preview_connecting' })
    assert.equal((await s.t.db.selectFrom('upload_tokens').selectAll().where('item_id', 'is not', null).execute()).length, 0)
    for (const st of ['ready', 'unreachable'] as const) {
      await repo.setPreviewUrl('p1', id, PREVIEW, st, { kind: 'agent', label: 'Claude' })
      assert.equal(await detail(), st)
      assert.equal((await mint(s, id)).status, 200)
    }
    await repo.setPreviewUrl('p1', id, null, 'ready', { kind: 'agent', label: 'Claude' })
    assert.equal(await detail(), null)
  })

  it('409 request_finished for a done or dismissed request', async () => {
    const s = await setup()
    const id = await withPreview(s, PREVIEW)
    for (const status of ['done', 'dismissed'] as const) {
      await createFeedbackRepo(s.t.db).setStatus('p1', id, status, { kind: 'user', label: 'Uma' })
      const res = await mint(s, id)
      assert.equal(res.status, 409)
      assert.deepEqual(await res.json(), { error: 'request_finished' })
    }
    assert.equal((await s.t.db.selectFrom('upload_tokens').selectAll().where('item_id', 'is not', null).execute()).length, 0)
  })

  it('404 for a non-member and an unknown item; 401 without a session or with an access token', async () => {
    const s = await setup()
    const id = await withPreview(s, PREVIEW)
    const stranger = await signIn(s.t, { email: 'stranger@example.com' })
    assert.equal((await mint(s, id, stranger.cookie)).status, 404)
    const unknown = await mint(s, 'nope')
    assert.equal(unknown.status, 404)
    assert.deepEqual(await unknown.json(), { error: 'not_found' })
    assert.equal((await mint(s, id, null)).status, 401)
    const { token } = await issueUploadToken(s.t.db, { userId: s.userId, projectId: 'p1' })
    assert.equal((await mint(s, id, null, { authorization: `Bearer ${token}` })).status, 401)
    assert.equal((await s.t.db.selectFrom('upload_tokens').selectAll().where('item_id', 'is not', null).execute()).length, 0)
  })
})

describe('status history in the detail', () => {
  it('lists who started and approved, and never an e-mail address', async () => {
    const s = await setup()
    const id = await s.upload(payload())
    const url = `/api/projects/p1/feedback/${id}`
    const send = (path: string, method: string, body?: unknown) =>
      s.t.app.request(path, { method, headers: { cookie: s.member.cookie, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    assert.equal((await send(url, 'PATCH', { status: 'in_progress' })).status, 200)
    assert.equal((await send(`${url}/approve`, 'POST')).status, 200)
    const { history } = (await (await send(url, 'GET')).json()) as { history: Record<string, unknown>[] }
    assert.deepEqual(history.map(({ at, ...h }) => (assert.equal(typeof at, 'number'), h)), [
      { from: 'new', to: 'in_progress', by: 'Dev', byKind: 'user' },
      { from: 'in_progress', to: 'approved', by: 'Dev', byKind: 'user', noPreview: true },
    ])
  })
})
