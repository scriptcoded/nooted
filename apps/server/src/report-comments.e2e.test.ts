// End-to-end walk through report comments: ingest, follow-up report comment, console API, MCP, migration.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { gunzipSync, gzipSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ReportPayload } from '@nooted/shared'
import { Migrator } from 'kysely/migration'
import { createApp } from './app.ts'
import { createFsBlobStore } from './blobs.ts'
import { migrateToLatest } from './db/migrate.ts'
import * as m001 from './db/migrations/001_init.ts'
import * as m002 from './db/migrations/002_capture_count.ts'
import * as m003 from './db/migrations/003_oauth.ts'
import * as m004 from './db/migrations/004_oauth_token_binding.ts'
import * as m005 from './db/migrations/005_collaboration.ts'
import * as m006 from './db/migrations/006_agent_activity.ts'
import { createKysely, openDatabase } from './db/node-sqlite-adapter.ts'
import type { DB } from './db/schema.ts'
import { createFeedbackRepo } from './feedback/repo.ts'
import { setup as oauthSetup } from './oauth/test-utils.ts'
import type { CaptureRenderer, RenderContext } from './render/renderer.ts'
import { stillKey } from './render/cache.ts'
import { issueUploadToken } from './sdk/tokens.ts'
import { createFakeOidc, signIn, testConfig } from './test-helpers.ts'

const SHOP = 'https://shop.example.com'
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
const device = { userAgent: CHROME, viewport: { width: 800, height: 600, devicePixelRatio: 2 } }
const jpeg = (tag: number) => Buffer.from([0xff, 0xd8, 0xff, tag])
const RRWEB_MARKERS = ['"type":2,', 'childNodes', 'rrweb', 'nodeId', 'secret', 'bundle.js', 'marker-']

const events = (tag: string, start: number) => [
  { type: 4, timestamp: start, data: { href: `${SHOP}/${tag}` } },
  { type: 2, timestamp: start + 1, data: { node: { id: 1, type: 0 }, marker: `marker-${tag}` } },
  { type: 3, timestamp: start + 2000, data: {} },
]
const mark = (name: string, selector: string) => ({ nodeId: 5, tag: 'button', role: 'button', name, text: name, selector, rect: { x: 1, y: 2, width: 3, height: 4 } })
const capture = (n: number, tag: string, overrides: Record<string, unknown> = {}) => ({
  n,
  url: `${SHOP}/${tag}`,
  capturedAt: 1_700_000_000_000,
  viewport: { width: 800, height: 600 },
  scroll: { x: 0, y: 0 },
  demo: false,
  events: events(tag, 1000 * n),
  marks: [] as unknown[],
  ...overrides,
})
const originalCaptures = [
  capture(1, 'cart', { marks: [mark('Add to cart', '#add-to-cart')] }),
  capture(2, 'checkout', { demo: true, events: events('checkout', 10_000).concat([{ type: 3, timestamp: 14_000, data: {} }]) }),
]
const followCaptures = [capture(1, 'pay', { marks: [mark('Pay now', '#pay-now')] })]
const body = (note: string, captures: unknown[], url = `${SHOP}/cart`) => ({
  clientReportId: randomUUID(),
  note,
  url,
  capturedAt: 1_700_000_000_000,
  release: 'v1',
  device,
  captures,
})
const gz = (b: unknown) => new Uint8Array(gzipSync(Buffer.from(JSON.stringify(b))))

type Json = Record<string, any>

describe('report comments end to end', () => {
  async function world() {
    const calls: { commentId: string; n: number; kind: 'still' | 'frames' }[] = []
    const renderer: CaptureRenderer = {
      available: () => true,
      still: async (ctx: RenderContext) => (calls.push({ commentId: ctx.commentId, n: ctx.capture.n, kind: 'still' }), jpeg(ctx.capture.n)),
      frames: async (ctx: RenderContext) => {
        calls.push({ commentId: ctx.commentId, n: ctx.capture.n, kind: 'frames' })
        return [{ t: 0, caption: '0:00  start', image: jpeg(100) }]
      },
      close: async () => {},
    }
    const s = await oauthSetup({ renderer })
    const { t } = s
    const now = Date.now()
    for (const id of ['p1', 'p2']) {
      await t.db.insertInto('projects').values({ id, name: id, public_key: `pk_${id}`, retention_days: 90, created_at: now }).execute()
      await t.db.insertInto('project_origins').values({ project_id: id, origin: SHOP }).execute()
    }
    const userId = (await t.db.selectFrom('users').select('id').where('email', '=', 'user@example.com').executeTakeFirstOrThrow()).id
    await t.db.insertInto('project_members').values({ project_id: 'p1', email_lower: 'user@example.com', user_id: userId }).execute()

    const upload = async (b: unknown) => {
      const { token } = await issueUploadToken(t.db, { userId, projectId: 'p1' })
      const res = await t.app.request('/api/sdk/reports', {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-encoding': 'gzip', 'content-type': 'application/json' },
        body: gz(b),
      })
      assert.equal(res.status, 201)
      return ((await res.json()) as { id: string }).id
    }
    let clock = now + 10_000
    const followUp = async (itemId: string, note: string, captures: unknown[]) => {
      const raw = body(note, captures, `${SHOP}/pay`)
      const repo = createFeedbackRepo(t.db, { now: () => clock++ })
      const comment = await repo.addReportComment('p1', itemId, { id: userId, name: 'Ada' }, { payload: ReportPayload.parse(raw), compressed: gz(raw) }, { blobs: t.blobs })
      assert.ok(comment)
      return comment.id
    }
    const get = (path: string, cookie: string | null = s.user.cookie) =>
      t.app.request(`/api/projects${path}`, { headers: cookie ? { cookie } : {} })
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
    const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
      const r = await c.callTool({ name, arguments: args })
      const content = r.content as { type: string; text?: string; data?: string; mimeType?: string }[]
      return { r, content, text: content.filter((x) => x.type === 'text').map((x) => x.text).join('\n'), isError: r.isError === true }
    }
    return { ...s, t, userId, upload, followUp, get, mcpClient, call, calls }
  }

  const storedEvents = async (w: Awaited<ReturnType<typeof world>>, commentId: string, n: number) => {
    const row = await w.t.db.selectFrom('feedback_comments').select('report_blob_key').where('id', '=', commentId).executeTakeFirstOrThrow()
    const blob = await w.t.blobs.get(row.report_blob_key!)
    assert.ok(blob)
    return (JSON.parse(gunzipSync(blob).toString()) as { captures: { n: number; events: unknown[] }[] }).captures.find((c) => c.n === n)!.events
  }

  it('walks ingest, follow-up, console API, events routes, MCP, change feed and approval', async () => {
    const w = await world()
    const id = await w.upload(body('Make [1] bigger, see [2]', originalCaptures))
    const fid = await w.followUp(id, 'Also [1] is wrong', followCaptures)
    assert.notEqual(fid, id)

    // (3) console detail
    const res = await w.get(`/p1/feedback/${id}`)
    assert.equal(res.status, 200)
    const text = await res.text()
    assert.ok(!text.includes('events') && !text.includes('marker-'))
    const detail = JSON.parse(text) as Json
    for (const k of ['captures', 'device', 'legacy']) assert.ok(!(k in detail), k)
    assert.equal(detail.comments.length, 2)
    const [orig, follow] = detail.comments as Json[]
    assert.equal(orig!.id, id)
    assert.equal(orig!.kind, 'report')
    assert.equal(orig!.body, 'Make [1] bigger, see [2]')
    assert.deepEqual(orig!.report.captures.map((c: Json) => c.n), [1, 2])
    assert.equal(orig!.report.captures[0].marks[0].selector, '#add-to-cart')
    assert.equal(orig!.report.captures[1].demo, true)
    assert.equal(follow!.id, fid)
    assert.equal(follow!.kind, 'report')
    assert.equal(follow!.body, 'Also [1] is wrong')
    assert.equal(follow!.report.legacy, false)
    assert.deepEqual(follow!.report.captures.map((c: Json) => c.n), [1])
    assert.equal(follow!.report.captures[0].marks[0].selector, '#pay-now')
    assert.equal(follow!.report.url, `${SHOP}/pay`)

    // (4) events routes
    const ev = (item: string, comment: string, n: number, cookie: string | null = w.user.cookie) => w.get(`/p1/feedback/${item}/comments/${comment}/captures/${n}/events`, cookie)
    const e1 = await (await ev(id, id, 1)).json()
    const e2 = await (await ev(id, id, 2)).json()
    const f1 = await (await ev(id, fid, 1)).json()
    assert.deepEqual(e1, await storedEvents(w, id, 1))
    assert.deepEqual(e2, await storedEvents(w, id, 2))
    assert.deepEqual(f1, await storedEvents(w, fid, 1))
    assert.notDeepEqual(e1, f1)
    assert.deepEqual(f1, followCaptures[0]!.events)

    const other = await w.upload(body('another', [capture(1, 'cart')]))
    const otherFollow = await w.followUp(other, 'else', followCaptures)
    const plain = await createFeedbackRepo(w.t.db).addComment('p1', id, { kind: 'user', userId: w.userId, label: 'Ada' }, 'just talk')
    assert.ok(plain)
    assert.equal((await ev(id, plain.id, 1)).status, 404, 'plain comment')
    assert.equal((await ev(id, otherFollow, 1)).status, 404, "another item's comment")
    assert.equal((await ev(id, 'nope', 1)).status, 404, 'unknown comment')
    assert.equal((await ev(id, fid, 2)).status, 404, 'n out of range')
    assert.equal((await ev(id, id, 3)).status, 404, 'n out of range (original)')
    assert.equal((await ev(id, id, 0)).status, 404, 'n zero')
    assert.equal((await ev(id, id, 1, w.other.cookie)).status, 404, 'non-member')
    assert.equal((await ev(id, fid, 1, w.other.cookie)).status, 404, 'non-member follow-up')

    // (5) MCP digest and frames
    const c = await w.mcpClient()
    const digest = await w.call(c, 'get_feedback', { itemId: id })
    assert.ok(!digest.isError, digest.text)
    const [head, thread] = digest.text.split('## Discussion') as [string, string]
    assert.match(head, /Make \[1\] bigger, see \[2\]/)
    assert.match(head, /## Captures\n### \[1\] Pointed at, on \/cart[\s\S]*"Add to cart"[\s\S]*### \[2\] Recording/)
    assert.ok(!head.includes('Pay now'))
    assert.match(thread, new RegExp(`comment ${fid}\\b`))
    assert.match(thread, /Also \[1\] is wrong/)
    assert.match(thread, new RegExp(`#### Captures of comment ${fid}\\n##### \\[1\\] Pointed at, on /pay`))
    assert.match(thread, /"Pay now" \(button\): selector `#pay-now`/)
    assert.ok(!thread.includes('Add to cart'))
    for (const bad of RRWEB_MARKERS) assert.ok(!digest.text.includes(bad), bad)
    const labels = digest.content.flatMap((x, i) => (x.type === 'text' && digest.content[i + 1]?.type === 'image' ? [x.text!] : []))
    assert.equal(labels.length, 3)
    assert.match(labels[0]!, /^Original request \[1\] Pointed at/)
    assert.match(labels[1]!, /^Original request \[2\] Recording/)
    assert.match(labels[2]!, new RegExp(`^Comment ${fid} \\[1\\] Pointed at`))
    assert.ok(w.calls.some((x) => x.commentId === id && x.n === 1))
    assert.ok(w.calls.some((x) => x.commentId === fid && x.n === 1))

    const frames = async (args: Record<string, unknown>) => w.call(c, 'get_capture_frames', { itemId: id, ...args })
    const origFrame = await frames({ capture: 1 })
    assert.ok(!origFrame.isError, origFrame.text)
    assert.match(origFrame.text, /"Add to cart"/)
    assert.ok(!origFrame.text.includes('Pay now'))
    const followFrame = await frames({ capture: 1, commentId: fid })
    assert.ok(!followFrame.isError, followFrame.text)
    assert.match(followFrame.text, /"Pay now"/)
    assert.ok(!followFrame.text.includes('Add to cart'))
    for (const r of [origFrame, followFrame]) for (const bad of RRWEB_MARKERS) assert.ok(!r.text.includes(bad), bad)
    assert.equal((await frames({ capture: 1, commentId: id })).isError, false, 'commentId = item id is the original')
    for (const args of [{ capture: 1, commentId: plain.id }, { capture: 1, commentId: 'nope' }, { capture: 5 }, { capture: 2, commentId: fid }, { capture: 1, commentId: otherFollow }]) {
      const r = await frames(args)
      assert.equal(r.text, 'Not found.', JSON.stringify(args))
    }
    // The caller is not a member of p2: its items are not found.
    await w.t.db.insertInto('feedback_items').values({
      id: 'p2item', project_id: 'p2', client_report_id: randomUUID(), reporter_id: w.userId, note: 'x', url: SHOP, captured_at: 1, release: null, blob_key: 'missing', capture_count: 0, created_at: 1,
    }).execute()
    assert.equal((await w.call(c, 'get_feedback', { itemId: 'p2item' })).text, 'Not found.')
    assert.equal((await w.call(c, 'get_capture_frames', { itemId: 'p2item', capture: 1 })).text, 'Not found.')

    // The original's render cache keys start with the request id; the follow-up's with its own id.
    const key = stillKey({ projectId: 'p1', commentId: id, n: 1 })
    assert.ok(key.startsWith(`projects/p1/renders/${id}/`))

    // (6) change feed
    const feed = await w.call(c, 'list_changes', { projectId: 'p1' })
    assert.ok(!feed.isError, feed.text)
    const entry = (feed.r.structuredContent as { entries: { id: string; latestComment: { authorKind: string } | null }[] }).entries.find((e) => e.id === id)
    assert.equal(entry?.latestComment?.authorKind, 'user')
    await c.close()

    // (8) approval stays through a follow-up report comment
    assert.equal(await createFeedbackRepo(w.t.db).approve('p1', id, w.userId), 'ok')
    await w.followUp(id, 'One more [1]', followCaptures)
    const row = await w.t.db.selectFrom('feedback_items').select(['status', 'approved_by']).where('id', '=', id).executeTakeFirstOrThrow()
    assert.equal(row.status, 'approved')
    assert.equal(row.approved_by, w.userId)
    const after = (await (await w.get(`/p1/feedback/${id}`)).json()) as Json
    assert.equal(after.status, 'approved')
    assert.equal(after.comments.filter((x: Json) => x.kind === 'report').length, 3)
  })

  it('reads data migrated from a version 006 database', async () => {
    const db = createKysely<DB>(openDatabase(':memory:'))
    const blobs = createFsBlobStore(await mkdtemp(join(tmpdir(), 'nooted-e2e-blobs-')))
    const old = new Migrator({
      db,
      provider: {
        getMigrations: async () => ({
          '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004,
          '005_collaboration': m005, '006_agent_activity': m006,
        }),
      },
    })
    assert.equal((await old.migrateToLatest()).error, undefined)
    const now = Date.now()
    await db.insertInto('users').values({ id: 'u-old', issuer: 'i', subject: 'old', email: 'ada@example.com', email_verified: 1, name: 'Ada', created_at: now }).execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'P', public_key: 'pk_1', retention_days: 90, created_at: now }).execute()
    await db.insertInto('project_origins').values({ project_id: 'p1', origin: SHOP }).execute()
    const blobKey = 'projects/p1/reports/legacy-item.json.gz'
    await blobs.put(blobKey, gz(body('Old request [1]', [capture(1, 'cart', { marks: [mark('Add to cart', '#add-to-cart')] })])))
    await db.insertInto('feedback_items').values({
      id: 'legacy-item', project_id: 'p1', client_report_id: 'c-old', reporter_id: 'u-old', note: 'Old request [1]', url: `${SHOP}/cart`,
      captured_at: 1_700_000_000_000, release: 'v1', blob_key: blobKey, capture_count: 1, created_at: 500, updated_at: 500,
    }).execute()
    await migrateToLatest(db)

    const oidc = createFakeOidc()
    const app = createApp({ config: testConfig, db, blobs, oidc })
    const member = await signIn({ app, oidc }, { email: 'dev@example.com', name: 'Dev' })
    const uid = (await db.selectFrom('users').select('id').where('email', '=', 'dev@example.com').executeTakeFirstOrThrow()).id
    await db.insertInto('project_members').values({ project_id: 'p1', email_lower: 'dev@example.com', user_id: uid }).execute()

    const res = await app.request('/api/projects/p1/feedback/legacy-item', { headers: { cookie: member.cookie } })
    assert.equal(res.status, 200)
    const detail = (await res.json()) as Json
    assert.equal(detail.comments.length, 1)
    const first = detail.comments[0]
    assert.equal(first.id, 'legacy-item')
    assert.equal(first.kind, 'report')
    assert.equal(first.body, 'Old request [1]')
    assert.equal(first.report.legacy, false)
    assert.equal(first.report.captures.length, 1)
    assert.equal(first.report.captures[0].marks[0].selector, '#add-to-cart')
    const evRes = await app.request('/api/projects/p1/feedback/legacy-item/comments/legacy-item/captures/1/events', { headers: { cookie: member.cookie } })
    assert.equal(evRes.status, 200)
    assert.deepEqual(await evRes.json(), events('cart', 1000))
    await db.destroy()
  })
})
