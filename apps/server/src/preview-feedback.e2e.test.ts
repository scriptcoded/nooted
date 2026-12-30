// End-to-end walk through preview feedback: console link, preview-origin token calls, report comment, MCP, end of request.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createFeedbackRepo } from './feedback/repo.ts'
import { setup as oauthSetup } from './oauth/test-utils.ts'
import type { CaptureRenderer, RenderContext } from './render/renderer.ts'
import { hashUploadToken, issueUploadToken } from './sdk/tokens.ts'

const SHOP = 'https://shop.example.com'
const PREVIEW = 'https://abc.trycloudflare.com'
const EVIL = 'https://evil.example'
const jpeg = (tag: number) => Buffer.from([0xff, 0xd8, 0xff, tag])
const device = { userAgent: 'Mozilla/5.0 Chrome/156.0.0.0', viewport: { width: 800, height: 600, devicePixelRatio: 2 } }
const events = (tag: string, start: number) => [
  { type: 4, timestamp: start, data: { href: `${PREVIEW}/${tag}` } },
  { type: 2, timestamp: start + 1, data: { node: { id: 1, type: 0 } } },
  { type: 3, timestamp: start + 2000, data: {} },
]
const mark = (name: string, selector: string) => ({ nodeId: 5, tag: 'button', role: 'button', name, text: name, selector, rect: { x: 1, y: 2, width: 3, height: 4 } })
const capture = (n: number, tag: string, overrides: Record<string, unknown> = {}) => ({
  n,
  url: `${PREVIEW}/${tag}`,
  capturedAt: 1_700_000_000_000,
  viewport: { width: 800, height: 600 },
  scroll: { x: 0, y: 0 },
  demo: false,
  events: events(tag, 1000 * n),
  marks: [] as unknown[],
  ...overrides,
})
const report = (note: string, captures: unknown[], url = `${PREVIEW}/pay`, clientReportId: string = randomUUID()) => ({
  clientReportId,
  note,
  url,
  capturedAt: 1_700_000_000_000,
  release: 'v1',
  device,
  captures,
})
const previewReport = (clientReportId?: string) =>
  report('Make [1] bigger', [capture(1, 'pay', { marks: [mark('Pay now', '#pay-now')] }), capture(2, 'done', { demo: true, events: events('done', 10_000) })], `${PREVIEW}/pay`, clientReportId)
const gz = (b: unknown) => new Uint8Array(gzipSync(Buffer.from(JSON.stringify(b))))

type Json = Record<string, any>

describe('preview feedback end to end', () => {
  async function world() {
    const renderer: CaptureRenderer = {
      available: () => true,
      still: async (ctx: RenderContext) => jpeg(ctx.capture.n),
      frames: async () => [{ t: 0, caption: '0:00  start', image: jpeg(100) }],
      close: async () => {},
    }
    const s = await oauthSetup({ renderer })
    const { t } = s
    const now = Date.now()
    await t.db.insertInto('projects').values({ id: 'p1', name: 'p1', public_key: 'pk_p1', retention_days: 90, created_at: now }).execute()
    await t.db.insertInto('project_origins').values({ project_id: 'p1', origin: SHOP }).execute()
    await t.db.insertInto('projects').values({ id: 'p2', name: 'p2', public_key: 'pk_p2', retention_days: 90, created_at: now }).execute()
    await t.db.insertInto('project_origins').values({ project_id: 'p2', origin: 'https://other.example.org' }).execute()
    const idOf = async (email: string) => (await t.db.selectFrom('users').select('id').where('email', '=', email).executeTakeFirstOrThrow()).id
    const userId = await idOf('user@example.com')
    const otherId = await idOf('other@example.com')
    for (const [email, id] of [['user@example.com', userId], ['other@example.com', otherId]] as const) {
      await t.db.insertInto('project_members').values({ project_id: 'p1', email_lower: email, user_id: id }).execute()
    }
    const originsBefore = await t.db.selectFrom('project_origins').selectAll().orderBy('project_id').orderBy('origin').execute()

    // (1) a new request through an ordinary token
    const { token: ordinary } = await issueUploadToken(t.db, { userId, projectId: 'p1' })
    const ord = await t.app.request('/api/sdk/reports', {
      method: 'POST',
      headers: { authorization: `Bearer ${ordinary}`, 'content-encoding': 'gzip', origin: SHOP },
      body: gz(report('Original [1]', [capture(1, 'cart', { marks: [mark('Add to cart', '#add')] })], `${SHOP}/cart`)),
    })
    assert.equal(ord.status, 201)
    const itemId = ((await ord.json()) as { id: string }).id
    assert.ok(await createFeedbackRepo(t.db).setPreviewUrl('p1', itemId, `${PREVIEW}/#old`, null, { kind: 'agent', label: 'Claude' }))

    const get = (path: string, cookie: string | null = s.user.cookie) => t.app.request(`/api/projects${path}`, { headers: cookie ? { cookie } : {} })
    const link = async (cookie = s.user.cookie, item = itemId) => {
      const res = await t.app.request(`/api/projects/p1/feedback/${item}/preview-token`, { method: 'POST', headers: { cookie } })
      assert.equal(res.status, 200)
      const { url, expiresAt } = (await res.json()) as { url: string; expiresAt: number }
      const u = new URL(url)
      assert.equal(u.origin, PREVIEW)
      assert.equal(u.hash.startsWith('#nooted=nt_'), true)
      return { token: u.hash.slice('#nooted='.length), url, expiresAt }
    }
    const send = (token: string, origin: string | undefined, b: unknown = previewReport()) =>
      t.app.request('/api/sdk/reports', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-encoding': 'gzip', ...(origin ? { origin } : {}) },
        body: gz(b),
      })
    const details = (token: string, origin = PREVIEW) => t.app.request('/api/sdk/token', { headers: { authorization: `Bearer ${token}`, origin } })
    const preflight = (origin: string) => t.app.request('/api/sdk/reports', { method: 'OPTIONS', headers: { origin, 'access-control-request-method': 'POST' } })
    const count = async (table: 'feedback_items' | 'feedback_comments') => Number((await t.db.selectFrom(table).select((e) => e.fn.countAll().as('n')).executeTakeFirstOrThrow()).n)
    const setStatus = (status: string) => t.db.updateTable('feedback_items').set({ status, approved_by: null, approved_at: null }).where('id', '=', itemId).execute()
    const mcpClient = async () => {
      const { tokens } = await s.connect()
      const transport = new StreamableHTTPClientTransport(new URL('http://localhost:5173/mcp'), {
        requestInit: { headers: { authorization: `Bearer ${tokens.access_token}` } },
        fetch: (input, init) => Promise.resolve(t.app.request(String(input instanceof URL ? input.href : input), init)),
      })
      const c = new Client({ name: 'test', version: '1' })
      await c.connect(transport)
      return c
    }
    return { ...s, t, userId, otherId, itemId, get, link, send, details, preflight, count, setStatus, mcpClient, originsBefore }
  }

  it('walks the link, the token calls, the report comment and the end of the request', async () => {
    const w = await world()
    const { t, itemId } = w

    // (2) the console link: fragment stripped from the stored URL, token in the fragment
    const first = await w.link()
    assert.equal(first.url.startsWith(`${PREVIEW}/#nooted=`), true)
    assert.ok(first.expiresAt > Date.now() + 3.9 * 3600_000 && first.expiresAt <= Date.now() + 4 * 3600_000)

    // (3) preview origin calls
    const pre = await w.preflight(PREVIEW)
    assert.equal(pre.status, 204)
    assert.equal(pre.headers.get('access-control-allow-origin'), PREVIEW)

    const info = await w.details(first.token)
    assert.equal(info.status, 200)
    const infoBody = (await info.json()) as Json
    assert.deepEqual(Object.keys(infoBody).sort(), ['expiresAt', 'user'])
    assert.equal(infoBody.expiresAt, first.expiresAt)
    assert.deepEqual(infoBody.user, { name: 'Test User', email: 'user@example.com' })
    assert.equal(info.headers.get('access-control-allow-origin'), PREVIEW)

    const listBefore = ((await (await w.get('/p1/feedback')).json()) as { items: Json[] }).items
    assert.equal(listBefore.length, 1)
    const statusBefore = listBefore[0]!.status

    const clientId = randomUUID()
    const res = await w.send(first.token, PREVIEW, previewReport(clientId))
    assert.equal(res.status, 201)
    assert.equal(res.headers.get('access-control-allow-origin'), PREVIEW)
    const created = (await res.json()) as { id: string; commentId: string }
    assert.equal(created.id, itemId)
    assert.ok(created.commentId && created.commentId !== itemId)

    const listAfter = ((await (await w.get('/p1/feedback')).json()) as { items: Json[] }).items
    assert.equal(listAfter.length, 1, 'no new request')
    assert.equal(listAfter[0]!.status, statusBefore)

    const detail = (await (await w.get(`/p1/feedback/${itemId}`)).json()) as Json
    const reports = (detail.comments as Json[]).filter((c) => c.kind === 'report')
    assert.equal(reports.length, 2)
    assert.equal(reports[0]!.id, itemId)
    assert.equal(reports[0]!.body, 'Original [1]')
    assert.deepEqual(reports[0]!.report.captures.map((c: Json) => c.n), [1])
    assert.equal(reports[0]!.report.captures[0].marks[0].selector, '#add')
    assert.equal(reports[1]!.id, created.commentId)
    assert.equal(reports[1]!.authorKind, 'user')
    assert.equal(reports[1]!.authorLabel, 'Test User')
    assert.equal(reports[1]!.body, 'Make [1] bigger')
    assert.deepEqual(reports[1]!.report.captures.map((c: Json) => c.n), [1, 2])
    assert.equal(reports[1]!.report.captures[0].marks[0].selector, '#pay-now')
    assert.equal(reports[1]!.report.captures[1].demo, true)
    assert.equal(detail.status, statusBefore)

    // retry of the same client report id
    const comments = await w.count('feedback_comments')
    const retry = await w.send(first.token, PREVIEW, previewReport(clientId))
    assert.equal(retry.status, 200)
    assert.deepEqual(await retry.json(), created)
    assert.equal(await w.count('feedback_comments'), comments)
    assert.equal(await w.count('feedback_items'), 1)

    // (4) negative paths
    const evil = await w.send(first.token, EVIL)
    assert.equal(evil.status, 403)
    assert.equal(await w.count('feedback_comments'), comments)
    const asBearer = (path: string) => t.app.request(path, { headers: { authorization: `Bearer ${first.token}` } })
    assert.equal((await asBearer('/api/projects')).status, 401)
    assert.equal((await asBearer(`/api/projects/p1/feedback/${itemId}`)).status, 401)
    const { token: ordinary } = await issueUploadToken(t.db, { userId: w.userId, projectId: 'p1' })
    assert.equal((await w.details(ordinary, SHOP)).status, 404)

    // (10) MCP sees the preview report
    const c = await w.mcpClient()
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await c.callTool({ name, arguments: args })
      const content = r.content as { type: string; text?: string }[]
      return { r, text: content.filter((x) => x.type === 'text').map((x) => x.text).join('\n') }
    }
    const digest = await call('get_feedback', { itemId })
    const thread = digest.text.split('## Discussion')[1] ?? ''
    assert.match(thread, new RegExp(`comment ${created.commentId}\\b`))
    assert.match(thread, /Make \[1\] bigger/)
    assert.match(thread, new RegExp(`#### Captures of comment ${created.commentId}\\n##### \\[1\\] Pointed at`))
    assert.match(thread, /"Pay now" \(button\): selector `#pay-now`/)
    const feed = await call('list_changes', { projectId: 'p1' })
    const entry = (feed.r.structuredContent as { entries: { id: string; latestComment: { authorKind: string } | null }[] }).entries.find((e) => e.id === itemId)
    assert.equal(entry?.latestComment?.authorKind, 'user')
    await c.close()

    // (5) approval stays
    assert.equal(await createFeedbackRepo(t.db).approve('p1', itemId, w.userId), 'ok')
    assert.equal((await w.send(first.token, PREVIEW)).status, 201)
    const approved = await t.db.selectFrom('feedback_items').select(['status', 'approved_by']).where('id', '=', itemId).executeTakeFirstOrThrow()
    assert.deepEqual({ ...approved }, { status: 'approved', approved_by: w.userId })

    // (6) replacement, and another member's link coexists
    const otherLink = await w.link(w.other.cookie)
    const second = await w.link()
    assert.notEqual(second.token, first.token)
    assert.equal((await w.details(first.token)).status, 401)
    assert.equal((await w.send(first.token, PREVIEW)).status, 401)
    assert.equal((await w.details(second.token)).status, 200)
    assert.equal((await w.details(otherLink.token)).status, 200)
    assert.equal((await w.send(otherLink.token, PREVIEW)).status, 201)
    const otherComment = (await t.db.selectFrom('feedback_comments').select('author_label').where('item_id', '=', itemId).orderBy('created_at', 'desc').executeTakeFirstOrThrow())
    assert.equal(otherComment.author_label, 'Test User')

    // (9) the cap
    await t.db.updateTable('upload_tokens').set({ report_count: 49 }).where('hash', '=', hashUploadToken(second.token)).execute()
    assert.equal((await w.send(second.token, PREVIEW)).status, 201)
    const before429 = await w.count('feedback_comments')
    assert.equal((await w.send(second.token, PREVIEW)).status, 429)
    assert.equal(await w.count('feedback_comments'), before429)

    // (8) expiry
    const expiring = await w.link()
    await t.db.updateTable('upload_tokens').set({ expires_at: Date.now() - 1 }).where('hash', '=', hashUploadToken(expiring.token)).execute()
    assert.equal((await w.send(expiring.token, PREVIEW)).status, 401)
    assert.equal((await w.details(expiring.token)).status, 401)

    // (7) end of request: dismissed, then done
    for (const status of ['dismissed', 'done']) {
      await w.setStatus('in_progress')
      const live = await w.link()
      assert.equal((await w.send(live.token, PREVIEW)).status, 201)
      assert.equal((await w.preflight(PREVIEW)).status, 204)
      await w.setStatus(status)
      const n = await w.count('feedback_comments')
      assert.equal((await w.send(live.token, PREVIEW)).status, 401, status)
      assert.equal((await w.details(live.token)).status, 401, status)
      assert.equal((await w.preflight(PREVIEW)).status, 403, status)
      assert.equal(await w.count('feedback_comments'), n)
    }

    // (11) project origins never touched
    const originsAfter = await t.db.selectFrom('project_origins').selectAll().orderBy('project_id').orderBy('origin').execute()
    assert.deepEqual(originsAfter, w.originsBefore)
  })
})
