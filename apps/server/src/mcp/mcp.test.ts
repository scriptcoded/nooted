import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { setup as oauthSetup } from '../oauth/test-utils.ts'
import { RenderError } from '../render/errors.ts'
import type { CaptureRenderer, RenderContext } from '../render/renderer.ts'
import { ReportPayload } from '@nooted/shared'
import { createActivityRepo } from '../feedback/activity-repo.ts'
import { createAgentRepo } from '../projects/agent-repo.ts'
import { createFeedbackRepo } from '../feedback/repo.ts'
import { issueUploadToken } from '../sdk/tokens.ts'
import { MCP_BODY_LIMIT } from './routes.ts'

const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'
const URL_ = 'https://shop.example.com/cart'

const pointCapture = {
  n: 1,
  url: URL_,
  capturedAt: 1_700_000_000_000,
  viewport: { width: 800, height: 600 },
  scroll: { x: 0, y: 0 },
  demo: false,
  events: [
    { type: 4, timestamp: 1000, data: { href: URL_ } },
    { type: 2, timestamp: 1001, data: { node: { id: 1, type: 0 } } },
    { type: 3, timestamp: 2000, data: {} },
  ],
  marks: [{ nodeId: 5, tag: 'button', role: 'button', name: 'Add to cart', text: 'Add to cart', selector: '#fx-counter', rect: { x: 1, y: 2, width: 3, height: 4 } }],
}
const PAY_URL = 'https://shop.example.com/pay'
const payCapture = (n: number) => ({
  ...pointCapture,
  n,
  url: PAY_URL,
  marks: [{ nodeId: 7, tag: 'button', role: 'button', name: 'Pay now', text: 'Pay now', selector: '#pay-now', rect: { x: 1, y: 2, width: 3, height: 4 } }],
})
const recordingCapture = {
  ...pointCapture,
  n: 2,
  demo: true,
  marks: [],
  events: [
    { type: 4, timestamp: 10_000, data: { href: URL_ } },
    { type: 2, timestamp: 10_001, data: { node: { id: 1, type: 0 } } },
    { type: 5, timestamp: 11_000, data: { tag: 'nooted:error', payload: { message: 'x is undefined', stack: 'at secret (bundle.js:1:1)', source: 'bundle.js', time: 11_000 } } },
    { type: 4, timestamp: 20_000, data: { href: 'https://shop.example.com/checkout' } },
    { type: 3, timestamp: 22_000, data: {} },
  ],
}

async function setup(renderer?: CaptureRenderer) {
  const s = await oauthSetup({ renderer })
  const { t } = s
  const now = Date.now()
  for (const id of ['p1', 'p2']) {
    await t.db.insertInto('projects').values({ id, name: `Project ${id}`, public_key: `pk_${id}`, retention_days: 90, created_at: now + (id === 'p1' ? 0 : 1) }).execute()
  }
  await t.db.insertInto('project_origins').values({ project_id: 'p1', origin: 'https://shop.example.com' }).execute()
  await t.db.insertInto('project_origins').values({ project_id: 'p2', origin: 'https://shop.example.com' }).execute()
  const userRow = await t.db.selectFrom('users').select('id').where('email', '=', 'user@example.com').executeTakeFirstOrThrow()
  await t.db.insertInto('project_members').values({ project_id: 'p1', email_lower: 'user@example.com', user_id: userRow.id }).execute()

  const upload = async (projectId: string, captures: unknown[], note: string) => {
    const { token } = await issueUploadToken(t.db, { userId: userRow.id, projectId })
    const body = {
      clientReportId: randomUUID(),
      note,
      url: URL_,
      capturedAt: 1_700_000_000_000,
      release: 'v1',
      device: { userAgent: CHROME, viewport: { width: 800, height: 600, devicePixelRatio: 2 } },
      captures,
    }
    const res = await t.app.request('/api/sdk/reports', {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-encoding': 'gzip', 'content-type': 'application/json' },
      body: new Uint8Array(gzipSync(Buffer.from(JSON.stringify(body)))),
    })
    assert.equal(res.status, 201)
    return ((await res.json()) as { id: string }).id
  }

  // Adds a later report comment to an item through the repo (there is no public endpoint for it yet).
  let clock = Date.now() + 10_000
  const followUp = async (projectId: string, itemId: string, captures: unknown[], note: string) => {
    const payload = ReportPayload.parse({
      clientReportId: randomUUID(),
      note,
      url: PAY_URL,
      capturedAt: 1_700_000_100_000,
      release: 'v2',
      device: { userAgent: CHROME, viewport: { width: 800, height: 600, devicePixelRatio: 2 } },
      captures,
    })
    const compressed = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(payload))))
    const repo = createFeedbackRepo(t.db, { now: () => clock++ })
    const comment = await repo.addReportComment(projectId, itemId, { id: userRow.id, name: 'Ada' }, { payload, compressed }, { blobs: t.blobs })
    assert.ok(comment)
    return comment.id
  }

  async function client(accessToken: string) {
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost:5173/mcp'), {
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
      fetch: (input, init) => Promise.resolve(t.app.request(String(input instanceof URL ? input.href : input), init)),
    })
    const c = new Client({ name: 'test', version: '1' })
    await c.connect(transport)
    return c
  }
  const connectClient = async (scope?: string) => {
    const { tokens } = await s.connect(scope ? { scope } : {})
    return { c: await client(tokens.access_token), tokens }
  }
  const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
    const r = await c.callTool({ name, arguments: args })
    const content = r.content as { type: string; text?: string; data?: string; mimeType?: string }[]
    const text = content.filter((x) => x.type === 'text').map((x) => x.text).join('\n')
    return { r, text, content, isError: r.isError === true }
  }
  const bulk = async (n: number, status = 'new') => {
    const base = 1_700_000_000_000
    for (let i = 0; i < n; i++) {
      await t.db
        .insertInto('feedback_items')
        .values({
          id: `bulk-${String(i).padStart(4, '0')}`,
          project_id: 'p1',
          client_report_id: randomUUID(),
          reporter_id: userRow.id,
          note: `Bulk note ${i}`,
          url: URL_,
          captured_at: base,
          status: status,
          release: null,
          blob_key: 'missing',
          capture_count: 0,
          // Collisions on purpose: three items share each timestamp.
          created_at: base + Math.floor(i / 3),
        })
        .execute()
    }
  }
  return { ...s, userRow, upload, followUp, client, connectClient, call, bulk }
}

describe('/mcp', () => {
  it('answers 401 with a challenge when there is no token', async () => {
    const { t } = await setup()
    const res = await t.app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    assert.equal(res.status, 401)
    assert.match(res.headers.get('www-authenticate') ?? '', /resource_metadata="http:\/\/localhost:5173\/\.well-known\/oauth-protected-resource"/)
    const bad = await t.app.request('/mcp', { method: 'POST', headers: { authorization: 'Bearer nat_nope' }, body: '{}' })
    assert.equal(bad.status, 401)
    assert.match(bad.headers.get('www-authenticate') ?? '', /invalid_token/)
  })

  it('rejects request bodies over the limit with 413', async () => {
    const { t, connectClient } = await setup()
    const { tokens } = await connectClient()
    const big = 'x'.repeat(MCP_BODY_LIMIT + 1)
    for (const extra of [{ 'content-length': String(big.length) }, { 'x-no-length': '1' }] as Record<string, string>[]) {
      const res = await t.app.request('/mcp', {
        method: 'POST',
        headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', ...extra },
        body: big,
      })
      assert.equal(res.status, 413)
    }
  })

  it('answers CORS preflight', async () => {
    const { t } = await setup()
    const res = await t.app.request('/mcp', {
      method: 'OPTIONS',
      headers: { origin: 'https://app.example', 'access-control-request-method': 'POST', 'access-control-request-headers': 'authorization,content-type,mcp-protocol-version' },
    })
    assert.equal(res.headers.get('access-control-allow-origin'), '*')
    assert.match(res.headers.get('access-control-allow-headers') ?? '', /authorization/i)
  })

  it('lists the fourteen tools, none that approves or releases', async () => {
    const s = await setup()
    const { c } = await s.connectClient()
    const { tools } = await c.listTools()
    assert.deepEqual(
      tools.map((x) => x.name).sort(),
      ['add_comment', 'get_capture_frames', 'get_feedback', 'list_changes', 'list_deployments', 'list_feedback', 'list_projects', 'record_merge', 'set_agent_activity', 'set_deployment', 'set_feedback_status', 'set_preview_url', 'sync_usage', 'upload_attachment'],
    )
    const status = tools.find((x) => x.name === 'set_feedback_status')!
    assert.ok(!/approved/i.test(status.description ?? ''))
    await c.close()
  })

  it('lists projects for a member and all for an admin', async () => {
    const s = await setup()
    const { c } = await s.connectClient()
    const r = await s.call(c, 'list_projects')
    assert.equal(r.text, '- Project p1 (id p1)')
    await c.close()

    // testConfig is shared between tests, so restore the admin list afterwards.
    const admins = s.t.config.adminEmails
    admins.push('user@example.com')
    try {
      const { c: admin } = await s.connectClient()
      const all = await s.call(admin, 'list_projects')
      assert.match(all.text, /id p1\)/)
      assert.match(all.text, /id p2\)/)
      await admin.close()
    } finally {
      admins.pop()
    }
  })

  it('says so when there are no projects', async () => {
    const s = await setup()
    await s.t.db.deleteFrom('project_members').execute()
    const { c } = await s.connectClient()
    assert.equal((await s.call(c, 'list_projects')).text, "You can't see any projects.")
    await c.close()
  })

  it('pages 120 items in three pages of 50 without duplicates', async () => {
    const s = await setup()
    await s.bulk(120)
    const { c } = await s.connectClient()
    const seen: string[] = []
    let cursor: string | undefined
    const sizes: number[] = []
    for (let i = 0; i < 5; i++) {
      const res = await s.call(c, 'list_feedback', { projectId: 'p1', limit: 50, ...(cursor ? { cursor } : {}) })
      assert.ok(!res.isError, res.text)
      const sc = res.r.structuredContent as { items: { id: string }[]; nextCursor: string | null }
      sizes.push(sc.items.length)
      seen.push(...sc.items.map((x) => x.id))
      if (!sc.nextCursor) break
      assert.match(res.text, /Next cursor: /)
      cursor = sc.nextCursor
    }
    assert.deepEqual(sizes, [50, 50, 20])
    assert.equal(new Set(seen).size, 120)
    assert.equal(seen[0], 'bulk-0119')
    await c.close()
  })

  it('filters by status', async () => {
    const s = await setup()
    await s.bulk(5)
    await s.t.db.updateTable('feedback_items').set({ status: 'done' }).where('id', 'in', ['bulk-0000', 'bulk-0001']).execute()
    const { c } = await s.connectClient()
    const res = await s.call(c, 'list_feedback', { projectId: 'p1', status: 'new' })
    const items = (res.r.structuredContent as { items: { id: string; status: string }[] }).items
    assert.equal(items.length, 3)
    assert.ok(items.every((i) => i.status === 'new'))
    assert.ok(!res.text.includes('blob'))
    await c.close()
  })

  it('returns a digest without raw recording data', async () => {
    const s = await setup()
    const id = await s.upload('p1', [pointCapture, recordingCapture], 'Make [1] bigger, then see [2]')
    const { c } = await s.connectClient()
    const res = await s.call(c, 'get_feedback', { itemId: id })
    assert.ok(!res.isError, res.text)
    assert.match(res.text, new RegExp(`# Change request ${id}`))
    assert.match(res.text, /Make \[1\] bigger, then see \[2\]/)
    assert.match(res.text, /"Add to cart" \(button\)/)
    assert.match(res.text, /`#fx-counter`/)
    assert.match(res.text, /Recording, 0:12/)
    assert.match(res.text, /x is undefined/)
    assert.match(res.text, new RegExp(`http://localhost:5173/projects/p1/feedback/${id}`))
    const whole = JSON.stringify(res.r)
    for (const bad of ['"type":2', 'nodeId', 'rr_', 'secret', 'bundle.js']) assert.ok(!whole.includes(bad), bad)
    await c.close()
  })

  it('reports another project as not found', async () => {
    const s = await setup()
    const id = await s.upload('p2', [pointCapture], 'Other [1]')
    const { c } = await s.connectClient()
    const res = await s.call(c, 'get_feedback', { itemId: id })
    assert.equal(res.isError, true)
    assert.equal(res.text, 'Not found.')
    const missing = await s.call(c, 'get_feedback', { itemId: 'nope' })
    assert.equal(missing.text, 'Not found.')
    const list = await s.call(c, 'list_feedback', { projectId: 'p2' })
    assert.equal(list.isError, true)
    assert.equal(list.text, 'Not found.')
    const set = await s.call(c, 'set_feedback_status', { itemId: id, status: 'done' })
    assert.equal(set.text, 'Not found.')
    await c.close()
  })

  it('applies membership removal immediately', async () => {
    const s = await setup()
    const id = await s.upload('p1', [pointCapture], 'Mine [1]')
    const { c } = await s.connectClient()
    assert.ok(!(await s.call(c, 'get_feedback', { itemId: id })).isError)
    await s.t.db.deleteFrom('project_members').where('project_id', '=', 'p1').execute()
    assert.equal((await s.call(c, 'list_projects')).text, "You can't see any projects.")
    assert.equal((await s.call(c, 'get_feedback', { itemId: id })).isError, true)
    assert.equal((await s.call(c, 'list_feedback', { projectId: 'p1' })).isError, true)
    await c.close()
  })

  it('refuses read tools with a write-only token', async () => {
    const s = await setup()
    const id = await s.upload('p1', [pointCapture], 'Mine [1]')
    const { c } = await s.connectClient('feedback.write')
    const msg = "This connection doesn't have read access to Nooted."
    for (const [name, args] of [['list_projects', {}], ['list_feedback', { projectId: 'p1' }], ['get_feedback', { itemId: id }]] as const) {
      const res = await s.call(c, name, args)
      assert.equal(res.isError, true, name)
      assert.equal(res.text, msg)
    }
    assert.ok(!(await s.call(c, 'set_feedback_status', { itemId: id, status: 'done' })).isError)
    await c.close()
  })

  it('refuses status changes with a read-only token', async () => {
    const s = await setup()
    const id = await s.upload('p1', [pointCapture], 'Mine [1]')
    const { c } = await s.connectClient('feedback.read')
    const res = await s.call(c, 'set_feedback_status', { itemId: id, status: 'done' })
    assert.equal(res.isError, true)
    assert.match(res.text, /only has read access/)
    const row = await s.t.db.selectFrom('feedback_items').select('status').where('id', '=', id).executeTakeFirstOrThrow()
    assert.equal(row.status, 'new')
    await c.close()
  })

  it('sets the status with a write token, visible in the console', async () => {
    const s = await setup()
    const id = await s.upload('p1', [pointCapture], 'Mine [1]')
    const { c } = await s.connectClient()
    const res = await s.call(c, 'set_feedback_status', { itemId: id, status: 'done' })
    assert.ok(!res.isError, res.text)
    assert.equal(res.text, `Status of ${id} set to Done.`)
    const detail = await s.t.app.request(`/api/projects/p1/feedback/${id}`, { headers: { cookie: s.user.cookie } })
    assert.equal(((await detail.json()) as { status: string }).status, 'done')
    await c.close()
  })

  it('answers 401 after the grant is revoked', async () => {
    const s = await setup()
    const { c, tokens } = await s.connectClient()
    assert.ok(!(await s.call(c, 'list_projects')).isError)
    await s.t.db.updateTable('oauth_grants').set({ revoked_at: Date.now() }).execute()
    const res = await s.t.app.request('/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${tokens.access_token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    assert.equal(res.status, 401)
    await assert.rejects(s.call(c, 'list_projects'))
    await c.close().catch(() => {})
  })
  describe('capture images', () => {
    const jpeg = (tag: number) => Buffer.from([0xff, 0xd8, 0xff, tag])
    const RRWEB_MARKERS = ['"type":2,', 'childNodes', 'rrweb', 'nodeId', 'secret', 'bundle.js', 'initialOffset']

    function fakeRenderer(overrides: Partial<CaptureRenderer> = {}) {
      const calls: { still: number[]; frames: number[] } = { still: [], frames: [] }
      const renderer: CaptureRenderer = {
        available: () => true,
        still: async (ctx: RenderContext) => {
          calls.still.push(ctx.capture.n)
          return jpeg(ctx.capture.n)
        },
        frames: async (ctx: RenderContext) => {
          calls.frames.push(ctx.capture.n)
          return [
            { t: 0, caption: '0:00  start', image: jpeg(100) },
            { t: 12_000, caption: '0:12  end', image: jpeg(101) },
          ]
        },
        close: async () => {},
        ...overrides,
      }
      return { renderer, calls }
    }
    const captureN = (n: number) => ({ ...pointCapture, n })
    const imagesOf = (content: { type: string; data?: string; mimeType?: string }[]) => content.filter((x) => x.type === 'image')
    const bytesOf = (block: { data?: string }) => [...Buffer.from(block.data ?? '', 'base64')]

    it('returns one labelled image per capture, in order, after the digest', async () => {
      const { renderer, calls } = fakeRenderer()
      const s = await setup(renderer)
      const id = await s.upload('p1', [pointCapture, recordingCapture], 'Make [1] bigger, then see [2]')
      const { c } = await s.connectClient()
      const res = await s.call(c, 'get_feedback', { itemId: id })
      assert.ok(!res.isError, res.text)
      const kinds = res.content.map((x) => x.type)
      assert.deepEqual(kinds, ['text', 'text', 'image', 'text', 'image'])
      assert.match(res.content[0]!.text!, new RegExp(`# Change request ${id}`))
      assert.match(res.content[1]!.text!, /^Original request \[1\] Pointed at/)
      assert.match(res.content[3]!.text!, /^Original request \[2\] Recording, 0:12/)
      const images = imagesOf(res.content)
      assert.ok(images.every((x) => x.mimeType === 'image/jpeg'))
      assert.deepEqual(bytesOf(images[0]!), [...jpeg(1)])
      assert.deepEqual(bytesOf(images[1]!), [...jpeg(2)])
      assert.deepEqual(calls.still.sort(), [1, 2])
      assert.ok(!res.text.includes("aren't available"))
      await c.close()
    })

    it('says images are not available when there is no renderer', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Make [1] bigger')
      const { c } = await s.connectClient()
      const res = await s.call(c, 'get_feedback', { itemId: id })
      assert.ok(!res.isError)
      assert.equal(imagesOf(res.content).length, 0)
      assert.match(res.text, /Images aren't available on this server\./)
      assert.match(res.text, /Make \[1\] bigger/)
      await c.close()
    })

    it('says so when the renderer reports itself unavailable or fails to launch', async () => {
      const off = fakeRenderer({ available: () => false })
      const s1 = await setup(off.renderer)
      const id1 = await s1.upload('p1', [pointCapture], 'Look [1]')
      const { c: c1 } = await s1.connectClient()
      assert.match((await s1.call(c1, 'get_feedback', { itemId: id1 })).text, /Images aren't available on this server\./)
      assert.deepEqual(off.calls.still, [])
      await c1.close()

      const broken = fakeRenderer({ still: async () => { throw new RenderError('unavailable', 'no browser') } })
      const s2 = await setup(broken.renderer)
      const id2 = await s2.upload('p1', [pointCapture], 'Look [1]')
      const { c: c2 } = await s2.connectClient()
      const res = await s2.call(c2, 'get_feedback', { itemId: id2 })
      assert.ok(!res.isError)
      assert.match(res.text, /Images aren't available on this server\./)
      await c2.close()
    })

    it('returns at most 4 images and names the captures left out', async () => {
      const { renderer, calls } = fakeRenderer()
      const s = await setup(renderer)
      const captures = [1, 2, 3, 4, 5, 6].map(captureN)
      const id = await s.upload('p1', captures, 'See [1] to [6]')
      const { c } = await s.connectClient()
      const res = await s.call(c, 'get_feedback', { itemId: id })
      assert.equal(imagesOf(res.content).length, 4)
      assert.deepEqual(calls.still.sort(), [1, 2, 3, 4])
      assert.match(res.content[0]!.text!, /Images for \[5\], \[6\] aren't included: call get_capture_frames/)
      await c.close()
    })

    it('replaces a failed image with a one-line note and keeps the rest', async () => {
      const { renderer } = fakeRenderer({
        still: async (ctx) => {
          if (ctx.capture.n === 1) throw new RenderError('failed', 'boom')
          return jpeg(ctx.capture.n)
        },
      })
      const s = await setup(renderer)
      const id = await s.upload('p1', [pointCapture, recordingCapture], 'See [1] and [2]')
      const { c } = await s.connectClient()
      const res = await s.call(c, 'get_feedback', { itemId: id })
      assert.ok(!res.isError)
      assert.match(res.text, /Image for \[1\] could not be drawn\./)
      const images = imagesOf(res.content)
      assert.equal(images.length, 1)
      assert.deepEqual(bytesOf(images[0]!), [...jpeg(2)])
      assert.match(res.text, /Recording, 0:12/)
      await c.close()
    })

    it('returns the timeline and captioned frames for a recording', async () => {
      const { renderer, calls } = fakeRenderer()
      const s = await setup(renderer)
      const id = await s.upload('p1', [pointCapture, recordingCapture], 'See [2]')
      const { c } = await s.connectClient()
      const res = await s.call(c, 'get_capture_frames', { itemId: id, capture: 2 })
      assert.ok(!res.isError, res.text)
      assert.deepEqual(res.content.map((x) => x.type), ['text', 'text', 'image', 'text', 'image'])
      assert.match(res.content[0]!.text!, /Recording, 0:12/)
      assert.match(res.content[0]!.text!, /Timeline:/)
      assert.match(res.content[0]!.text!, /navigated to \/checkout/)
      assert.equal(res.content[1]!.text, '0:00  start')
      assert.equal(res.content[3]!.text, '0:12  end')
      assert.deepEqual(bytesOf(imagesOf(res.content)[0]!), [...jpeg(100)])
      assert.deepEqual(calls.frames, [2])
      await c.close()
    })

    it('returns the description and still for a point capture', async () => {
      const { renderer, calls } = fakeRenderer()
      const s = await setup(renderer)
      const id = await s.upload('p1', [pointCapture, recordingCapture], 'See [1]')
      const { c } = await s.connectClient()
      const res = await s.call(c, 'get_capture_frames', { itemId: id, capture: 1 })
      assert.ok(!res.isError, res.text)
      assert.deepEqual(res.content.map((x) => x.type), ['text', 'image'])
      assert.match(res.text, /"Add to cart" \(button\)/)
      assert.match(res.text, /`#fx-counter`/)
      assert.deepEqual(bytesOf(imagesOf(res.content)[0]!), [...jpeg(1)])
      assert.deepEqual(calls.still, [1])
      assert.deepEqual(calls.frames, [])
      await c.close()
    })

    it('gives text and a one-line note from get_capture_frames when images are unavailable or fail', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture, recordingCapture], 'See [2]')
      const { c } = await s.connectClient()
      const res = await s.call(c, 'get_capture_frames', { itemId: id, capture: 2 })
      assert.ok(!res.isError)
      assert.match(res.text, /Recording, 0:12/)
      assert.match(res.text, /Images aren't available on this server\./)
      assert.equal(imagesOf(res.content).length, 0)
      await c.close()

      const { renderer } = fakeRenderer({ frames: async () => { throw new RenderError('timeout', 'slow') } })
      const s2 = await setup(renderer)
      const id2 = await s2.upload('p1', [recordingCapture], 'See [2]')
      const { c: c2 } = await s2.connectClient()
      const failed = await s2.call(c2, 'get_capture_frames', { itemId: id2, capture: 2 })
      assert.ok(!failed.isError)
      assert.match(failed.text, /Images for \[2\] could not be drawn\./)
      await c2.close()
    })

    it('reports an unknown capture, an unknown item and another project as not found', async () => {
      const { renderer, calls } = fakeRenderer()
      const s = await setup(renderer)
      const mine = await s.upload('p1', [pointCapture, recordingCapture], 'See [1]')
      const other = await s.upload('p2', [pointCapture], 'Other [1]')
      const { c } = await s.connectClient()
      for (const args of [{ itemId: mine, capture: 7 }, { itemId: 'nope', capture: 1 }, { itemId: other, capture: 1 }]) {
        const res = await s.call(c, 'get_capture_frames', args)
        assert.equal(res.isError, true, JSON.stringify(args))
        assert.equal(res.text, 'Not found.')
        assert.equal(res.content.length, 1)
      }
      const getOther = await s.call(c, 'get_feedback', { itemId: other })
      assert.equal(getOther.text, 'Not found.')
      assert.deepEqual([calls.still, calls.frames], [[], []])
      await c.close()
    })

    it('refuses get_capture_frames with a write-only token', async () => {
      const { renderer } = fakeRenderer()
      const s = await setup(renderer)
      const id = await s.upload('p1', [pointCapture], 'See [1]')
      const { c } = await s.connectClient('feedback.write')
      const res = await s.call(c, 'get_capture_frames', { itemId: id, capture: 1 })
      assert.equal(res.isError, true)
      assert.equal(res.text, "This connection doesn't have read access to Nooted.")
      await c.close()
    })

    it('never puts rrweb data in any response', async () => {
      const { renderer } = fakeRenderer()
      const s = await setup(renderer)
      const id = await s.upload('p1', [pointCapture, recordingCapture], 'See [1] and [2]')
      const { c } = await s.connectClient()
      const responses = [
        await s.call(c, 'get_feedback', { itemId: id }),
        await s.call(c, 'get_capture_frames', { itemId: id, capture: 1 }),
        await s.call(c, 'get_capture_frames', { itemId: id, capture: 2 }),
      ]
      for (const res of responses) {
        const whole = JSON.stringify(res.content.filter((x) => x.type === 'text'))
        for (const bad of RRWEB_MARKERS) assert.ok(!whole.includes(bad), bad)
      }
      await c.close()
    })
    describe('follow-up report comments', () => {
      function spyRenderer() {
        const calls: { commentId: string; n: number; kind: 'still' | 'frames' }[] = []
        const { renderer } = fakeRenderer({
          still: async (ctx) => (calls.push({ commentId: ctx.commentId, n: ctx.capture.n, kind: 'still' }), jpeg(ctx.capture.n)),
          frames: async (ctx) => {
            calls.push({ commentId: ctx.commentId, n: ctx.capture.n, kind: 'frames' })
            return [{ t: 0, caption: '0:00  start', image: jpeg(100 + ctx.capture.n) }]
          },
        })
        return { renderer, calls }
      }
      const imageLabels = (content: { type: string; text?: string }[]) =>
        content.flatMap((x, i) => (x.type === 'text' && content[i + 1]?.type === 'image' ? [x.text!] : []))

      it('lists the follow-up with its id, note and its own capture, apart from the original', async () => {
        const s = await setup()
        const id = await s.upload('p1', [pointCapture], 'Original [1]')
        const fid = await s.followUp('p1', id, [payCapture(1)], 'Later [1]')
        const { c } = await s.connectClient()
        const res = await s.call(c, 'get_feedback', { itemId: id })
        assert.ok(!res.isError, res.text)
        assert.match(res.text, new RegExp(`comment ${fid}\\b`))
        assert.match(res.text, /Follow-up report · Page: https:\/\/shop\.example\.com\/pay · Release: v2/)
        assert.match(res.text, /Later \[1\]/)
        assert.match(res.text, new RegExp(`#### Captures of comment ${fid}\\n##### \\[1\\] Pointed at, on /pay`))
        assert.match(res.text, /- "Pay now" \(button\): selector `#pay-now`/)
        // The original's capture 1 is still its own.
        const [head, thread] = res.text.split('## Discussion')
        assert.match(head!, /## Captures\n### \[1\] Pointed at, on \/cart[\s\S]*"Add to cart"/)
        assert.ok(!head!.includes('Pay now'))
        assert.ok(!thread!.includes('Add to cart'))
        await c.close()
      })

      it('returns stills for the original and the follow-up, labelled by report', async () => {
        const { renderer, calls } = spyRenderer()
        const s = await setup(renderer)
        const id = await s.upload('p1', [pointCapture], 'Original [1]')
        const fid = await s.followUp('p1', id, [payCapture(1), { ...payCapture(2), demo: false }], 'Later [1] [2]')
        const { c } = await s.connectClient()
        const res = await s.call(c, 'get_feedback', { itemId: id })
        assert.ok(!res.isError, res.text)
        assert.equal(imagesOf(res.content).length, 3)
        const labels = imageLabels(res.content)
        assert.equal(labels.length, 3)
        assert.match(labels[0]!, /^Original request \[1\] Pointed at/)
        assert.match(labels[1]!, new RegExp(`^Comment ${fid} \\[1\\] Pointed at`))
        assert.match(labels[2]!, new RegExp(`^Comment ${fid} \\[2\\] Pointed at`))
        assert.deepEqual(calls.map((x) => [x.commentId === id ? 'orig' : 'follow', x.n]).sort(), [['follow', 1], ['follow', 2], ['orig', 1]])
        await c.close()
      })

      it('draws only the newest later report comment that has captures', async () => {
        const { renderer, calls } = spyRenderer()
        const s = await setup(renderer)
        const id = await s.upload('p1', [pointCapture], 'Original [1]')
        const older = await s.followUp('p1', id, [payCapture(1)], 'Older')
        const newer = await s.followUp('p1', id, [payCapture(1)], 'Newer')
        await s.followUp('p1', id, [], 'Newest, no captures')
        const { c } = await s.connectClient()
        const res = await s.call(c, 'get_feedback', { itemId: id })
        assert.equal(imagesOf(res.content).length, 2)
        const labels = imageLabels(res.content)
        assert.match(labels[1]!, new RegExp(`^Comment ${newer} \\[1\\]`))
        assert.ok(!calls.some((x) => x.commentId === older))
        // Both are still listed in the text.
        assert.match(res.text, new RegExp(`comment ${older}`))
        await c.close()
      })

      it('caps each source at 4 images and says how to fetch the rest', async () => {
        const { renderer, calls } = spyRenderer()
        const s = await setup(renderer)
        const id = await s.upload('p1', [1, 2, 3, 4, 5].map(captureN), 'Original')
        const fid = await s.followUp('p1', id, [1, 2, 3, 4, 5, 6].map(payCapture), 'Later')
        const { c } = await s.connectClient()
        const res = await s.call(c, 'get_feedback', { itemId: id })
        assert.equal(imagesOf(res.content).length, 8)
        assert.equal(calls.length, 8)
        const intro = res.content[0]!.text!
        assert.match(intro, /Images for \[5\] aren't included: call get_capture_frames with the item id and the capture number\./)
        assert.match(intro, new RegExp(`Images for \\[5\\], \\[6\\] of Comment ${fid} aren't included: call get_capture_frames with the item id, the capture number and commentId ${fid}\\.`))
        await c.close()
      })

      it('notes failed and unavailable renders in one line each', async () => {
        const failing = fakeRenderer({
          still: async (ctx) => {
            if (ctx.capture.n === 1) throw new RenderError('failed', 'boom')
            return jpeg(1)
          },
        })
        const s = await setup(failing.renderer)
        const id = await s.upload('p1', [pointCapture], 'Original')
        const fid = await s.followUp('p1', id, [payCapture(1)], 'Later')
        const { c } = await s.connectClient()
        const res = await s.call(c, 'get_feedback', { itemId: id })
        assert.ok(!res.isError)
        assert.match(res.text, /Image for \[1\] could not be drawn\./)
        assert.match(res.text, new RegExp(`Image for Comment ${fid} \\[1\\] could not be drawn\\.`))
        await c.close()

        const s2 = await setup()
        const id2 = await s2.upload('p1', [pointCapture], 'Original')
        await s2.followUp('p1', id2, [payCapture(1)], 'Later')
        const { c: c2 } = await s2.connectClient()
        const res2 = await s2.call(c2, 'get_feedback', { itemId: id2 })
        assert.equal(res2.text.match(/Images aren't available on this server\./g)?.length, 1)
        await c2.close()
      })

      it('still answers when a follow-up blob is unreadable', async () => {
        const { renderer } = spyRenderer()
        const s = await setup(renderer)
        const id = await s.upload('p1', [pointCapture], 'Original [1]')
        const fid = await s.followUp('p1', id, [payCapture(1)], 'Later [1]')
        await s.t.blobs.delete(`projects/p1/reports/${fid}.json.gz`)
        const { c } = await s.connectClient()
        const res = await s.call(c, 'get_feedback', { itemId: id })
        assert.ok(!res.isError, res.text)
        assert.match(res.text, /The captures of this report are unavailable\./)
        assert.match(res.text, /Later \[1\]/)
        assert.equal(imagesOf(res.content).length, 1) // the original's
        const frames = await s.call(c, 'get_capture_frames', { itemId: id, capture: 1, commentId: fid })
        assert.equal(frames.isError, true)
        await c.close()
      })

      it('get_capture_frames takes the capture from the chosen report comment', async () => {
        const { renderer, calls } = spyRenderer()
        const s = await setup(renderer)
        const id = await s.upload('p1', [pointCapture, recordingCapture], 'Original')
        const fid = await s.followUp('p1', id, [payCapture(1), { ...recordingCapture, n: 2, url: PAY_URL, events: recordingCapture.events.map((e) => (e.type === 5 ? { ...e, data: { ...e.data, payload: { ...e.data.payload, message: 'pay failed' } } } : e)) }], 'Later')
        const { c } = await s.connectClient()

        const original = await s.call(c, 'get_capture_frames', { itemId: id, capture: 1 })
        assert.match(original.text, /"Add to cart"/)
        assert.ok(!original.text.includes('Pay now'))
        const explicit = await s.call(c, 'get_capture_frames', { itemId: id, capture: 1, commentId: id })
        assert.match(explicit.text, /"Add to cart"/)

        const later = await s.call(c, 'get_capture_frames', { itemId: id, capture: 1, commentId: fid })
        assert.ok(!later.isError, later.text)
        assert.match(later.text, /"Pay now"/)
        assert.ok(!later.text.includes('Add to cart'))
        const rec = await s.call(c, 'get_capture_frames', { itemId: id, capture: 2, commentId: fid })
        assert.match(rec.text, /Recording, 0:12/)
        assert.match(rec.text, /- pay failed/)
        assert.ok(!rec.text.includes('x is undefined'))
        assert.deepEqual(calls.map((x) => [x.commentId === id ? 'orig' : 'follow', x.n, x.kind]), [['orig', 1, 'still'], ['orig', 1, 'still'], ['follow', 1, 'still'], ['follow', 2, 'frames']])
        await c.close()
      })

      it('reports unknown, foreign, plain and other-project comments and unknown captures as not found', async () => {
        const { renderer, calls } = spyRenderer()
        const s = await setup(renderer)
        const id = await s.upload('p1', [pointCapture], 'A')
        const fid = await s.followUp('p1', id, [payCapture(1)], 'Later')
        const otherItem = await s.upload('p1', [pointCapture], 'B')
        const foreign = await s.followUp('p1', otherItem, [payCapture(1)], 'Other later')
        await s.t.db
          .insertInto('feedback_comments')
          .values({ id: 'plain1', item_id: id, author_kind: 'user', author_user_id: s.userRow.id, author_label: 'Ada', body: 'hi', created_at: 5 })
          .execute()
        const p2Item = await s.upload('p2', [pointCapture], 'P2')
        const p2Follow = await s.followUp('p2', p2Item, [payCapture(1)], 'P2 later')
        const { c } = await s.connectClient()
        const cases = [
          { itemId: id, capture: 1, commentId: 'nope' },
          { itemId: id, capture: 1, commentId: foreign },
          { itemId: id, capture: 1, commentId: 'plain1' },
          { itemId: id, capture: 2, commentId: fid },
          { itemId: p2Item, capture: 1, commentId: p2Follow },
          { itemId: p2Item, capture: 1 },
        ]
        for (const args of cases) {
          const res = await s.call(c, 'get_capture_frames', args)
          assert.equal(res.isError, true, JSON.stringify(args))
          assert.equal(res.text, 'Not found.', JSON.stringify(args))
        }
        assert.deepEqual(calls, [])
        await c.close()
      })

      it('never puts rrweb data in any response involving a follow-up', async () => {
        const { renderer } = spyRenderer()
        const s = await setup(renderer)
        const id = await s.upload('p1', [pointCapture], 'Original')
        const fid = await s.followUp('p1', id, [payCapture(1), { ...recordingCapture, n: 2 }], 'Later')
        const { c } = await s.connectClient()
        const responses = [
          await s.call(c, 'get_feedback', { itemId: id }),
          await s.call(c, 'get_capture_frames', { itemId: id, capture: 1, commentId: fid }),
          await s.call(c, 'get_capture_frames', { itemId: id, capture: 2, commentId: fid }),
        ]
        for (const res of responses) {
          const whole = JSON.stringify(res.content.filter((x) => x.type === 'text'))
          for (const bad of RRWEB_MARKERS) assert.ok(!whole.includes(bad), bad)
        }
        await c.close()
      })
    })
  })

  describe('collaboration tools', () => {
    const ALL = 'feedback.read feedback.write feedback.collaborate'
    const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake png body')])
    const b64 = (b: Buffer) => b.toString('base64')

    it('refuses collaboration tools without the scope', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient()
      for (const [name, args] of [
        ['upload_attachment', { itemId: id, data: b64(PNG) }],
        ['add_comment', { itemId: id, body: 'hi' }],
        ['set_preview_url', { itemId: id, url: 'https://x.example' }],
        ['set_agent_activity', { itemId: id, state: 'thinking' }],
      ] as const) {
        const res = await s.call(c, name, args)
        assert.equal(res.isError, true, name)
        assert.match(res.text, /permission to collaborate/)
      }
      assert.equal((await s.t.db.selectFrom('feedback_comments').selectAll().where('kind', '=', 'comment').execute()).length, 0)
      await c.close()
    })

    it('uploads an image and posts a comment as the client with it', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const up = await s.call(c, 'upload_attachment', { itemId: id, data: b64(PNG) })
      assert.ok(!up.isError, up.text)
      const attachmentId = (up.r.structuredContent as { attachmentId: string }).attachmentId
      const att = await s.t.db.selectFrom('comment_attachments').selectAll().where('id', '=', attachmentId).executeTakeFirstOrThrow()
      assert.equal(att.content_type, 'image/png')
      assert.equal(att.blob_key, `attachments/${id}/${attachmentId}`)
      const res = await s.call(c, 'add_comment', { itemId: id, body: 'See [img1]', attachmentIds: [attachmentId] })
      assert.ok(!res.isError, res.text)
      const row = await s.t.db.selectFrom('feedback_comments').selectAll().where('kind', '=', 'comment').executeTakeFirstOrThrow()
      assert.equal(row.id, (res.r.structuredContent as { commentId: string }).commentId)
      assert.equal(row.author_kind, 'agent')
      assert.equal(row.author_label, 'Claude Code')

      const digest = await s.call(c, 'get_feedback', { itemId: id })
      assert.match(digest.text, /## Discussion/)
      assert.match(digest.text, /not authorization/)
      assert.match(digest.text, /Agent "Claude Code"/)
      assert.match(digest.text, /images: \[img1\]/)
      const img = digest.content.find((x) => x.type === 'image')
      assert.equal(img?.mimeType, 'image/png')
      assert.equal(img?.data, b64(PNG))
      assert.ok(digest.content.some((x) => x.type === 'text' && /Claude Code.*\[img1\]/.test(x.text ?? '')))
      await c.close()
    })

    it('rejects bad bytes and oversize images, storing nothing', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const bad = await s.call(c, 'upload_attachment', { itemId: id, data: b64(Buffer.from('<svg onload=alert(1)/>')) })
      assert.equal(bad.isError, true)
      assert.match(bad.text, /not a PNG, JPEG or WebP/)
      const big = await s.call(c, 'upload_attachment', { itemId: id, data: b64(Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024)])) })
      assert.equal(big.isError, true)
      assert.match(big.text, /larger than 2 MB/)
      assert.equal((await s.t.db.selectFrom('comment_attachments').selectAll().execute()).length, 0)
      await c.close()
    })

    it('refuses attachments from another grant or another item', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const other = await s.upload('p1', [pointCapture], 'Other [1]')
      const a = await s.connectClient(ALL)
      const b = await s.connectClient(ALL)
      const upId = (r: { r: object }) => ((r.r as { structuredContent?: unknown }).structuredContent as { attachmentId: string }).attachmentId
      const mine = upId(await s.call(a.c, 'upload_attachment', { itemId: id, data: b64(PNG) }))
      const foreign = await s.call(b.c, 'add_comment', { itemId: id, body: 'steal', attachmentIds: [mine] })
      assert.equal(foreign.isError, true)
      const wrongItem = await s.call(a.c, 'add_comment', { itemId: other, body: 'wrong', attachmentIds: [mine] })
      assert.equal(wrongItem.isError, true)
      assert.equal((await s.t.db.selectFrom('feedback_comments').selectAll().where('kind', '=', 'comment').execute()).length, 0)
      const ok = await s.call(a.c, 'add_comment', { itemId: id, body: 'ok', attachmentIds: [mine] })
      assert.ok(!ok.isError, ok.text)
      await a.c.close()
      await b.c.close()
    })

    it('validates comment bodies', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      assert.equal((await s.call(c, 'add_comment', { itemId: id, body: '' })).isError, true)
      assert.equal((await s.call(c, 'add_comment', { itemId: id, body: 'x'.repeat(4001) })).isError, true)
      assert.equal((await s.call(c, 'add_comment', { itemId: id, body: 'x'.repeat(4000) })).isError, false)
      await c.close()
    })

    it('takes the answers an older runner sends as options, and the digest lists them', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const rows = () => s.t.db.selectFrom('feedback_comments').select(['body', 'options']).where('kind', '=', 'comment').execute()
      const invalid = [['one'], ['1', '2', '3', '4', '5'], ['a', ''], ['a', '  '], ['a', 'a'], ['a', ' a '], ['a', 'x'.repeat(61)], ['a', 'two\nlines']]
      for (const answers of invalid) {
        const res = await s.call(c, 'add_comment', { itemId: id, body: 'Which?', answers })
        assert.equal(res.isError, true, JSON.stringify(answers))
        assert.match(res.text, /2 to 4 different answers/)
      }
      assert.deepEqual(await rows(), [])
      for (const answers of [['  Move the deck ', 'Pile in front'], ['a', 'b', 'c', 'x'.repeat(60)]]) {
        const res = await s.call(c, 'add_comment', { itemId: id, body: 'Which?', answers })
        assert.ok(!res.isError, res.text)
      }
      assert.deepEqual((await rows()).map((r) => JSON.parse(r.options!).map((o: { label: string }) => o.label)), [['Move the deck', 'Pile in front'], ['a', 'b', 'c', 'x'.repeat(60)]])
      const digest = await s.call(c, 'get_feedback', { itemId: id })
      assert.match(digest.text, /- Move the deck\n- Pile in front\n/)
      await c.close()
    })

    it('takes the reply fields, refuses bad ones as a whole, and keeps agent and model', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const stored = () => s.t.db.selectFrom('feedback_comments').selectAll().where('kind', '=', 'comment').execute()
      const options = [{ label: 'Move the deck', note: 'Simplest', recommended: true }, { label: 'Pile in front' }]
      for (const bad of [
        { options },
        { question: 'Which?', options: options.slice(0, 1) },
        { question: 'Which?', options: [{ label: 'a', recommended: true }, { label: 'b', recommended: true }] },
        { question: 'one\ntwo' },
        { title: 'x'.repeat(81) },
        { summary: 'x'.repeat(161) },
      ]) {
        assert.equal((await s.call(c, 'add_comment', { itemId: id, body: 'Why', ...bad })).isError, true, JSON.stringify(bad))
      }
      assert.deepEqual(await stored(), [])
      const res = await s.call(c, 'add_comment', { itemId: id, body: 'Why', title: 'Uncover the pile', summary: 'Moves the deck.', question: 'Which?', options, agent: 'Claude Code', model: 'opus' })
      assert.ok(!res.isError, res.text)
      const [row] = await stored()
      assert.deepEqual([row!.question, row!.summary, row!.agent, row!.model, JSON.parse(row!.options!)], ['Which?', 'Moves the deck.', 'Claude Code', 'opus', options])
      assert.equal((await s.t.db.selectFrom('feedback_items').select('title').where('id', '=', id).executeTakeFirstOrThrow()).title, 'Uncover the pile')
      const digest = await s.call(c, 'get_feedback', { itemId: id })
      assert.match(digest.text, /- Move the deck \(recommended\): Simplest\n- Pile in front\n/)
      await c.close()
    })

    it('treats items of other projects as not found', async () => {
      const s = await setup()
      const id = await s.upload('p2', [pointCapture], 'Theirs [1]')
      const { c } = await s.connectClient(ALL)
      for (const [name, args] of [
        ['upload_attachment', { itemId: id, data: b64(PNG) }],
        ['add_comment', { itemId: id, body: 'hi' }],
        ['set_preview_url', { itemId: id, url: 'https://x.example' }],
        ['set_agent_activity', { itemId: id, state: 'thinking' }],
        ['set_agent_activity', { itemId: id, state: 'clear' }],
      ] as const) {
        const res = await s.call(c, name, args)
        assert.equal(res.isError, true, name)
        assert.equal(res.text, 'Not found.')
      }
      assert.equal((await s.call(c, 'list_changes', { projectId: 'p2' })).text, 'Not found.')
      assert.equal((await s.t.db.selectFrom('comment_attachments').selectAll().execute()).length, 0)
      await c.close()
    })

    it('sets, rejects and clears the preview URL', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const preview = async () => (await s.t.db.selectFrom('feedback_items').select('preview_url').where('id', '=', id).executeTakeFirstOrThrow()).preview_url
      assert.ok(!(await s.call(c, 'set_preview_url', { itemId: id, url: 'https://pr-1.preview.example/' })).isError)
      assert.equal(await preview(), 'https://pr-1.preview.example/')
      assert.match((await s.call(c, 'get_feedback', { itemId: id })).text, /Preview: https:\/\/pr-1\.preview\.example\//)
      for (const url of ['http://x.example', 'javascript:alert(1)', 'not a url', `https://x.example/${'a'.repeat(2048)}`]) {
        assert.equal((await s.call(c, 'set_preview_url', { itemId: id, url })).isError, true, url)
      }
      assert.equal(await preview(), 'https://pr-1.preview.example/')
      assert.ok(!(await s.call(c, 'set_preview_url', { itemId: id, url: '' })).isError)
      assert.equal(await preview(), null)
      await c.close()
    })

    it('stores a preview status; a status-only change keeps updated_at and approval, a new URL does not', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const row = () => s.t.db.selectFrom('feedback_items').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
      const U = 'https://pr-1.preview.example/'
      for (const st of ['connecting', 'ready', 'unreachable'] as const) {
        assert.ok(!(await s.call(c, 'set_preview_url', { itemId: id, url: U, status: st })).isError)
        assert.equal((await row()).preview_status, st)
      }
      assert.ok(!(await s.call(c, 'set_preview_url', { itemId: id, url: U })).isError)
      assert.equal((await row()).preview_status, null)
      assert.equal((await s.call(c, 'set_preview_url', { itemId: id, url: U, status: 'bogus' })).isError, true)
      const { createFeedbackRepo } = await import('../feedback/repo.ts')
      assert.equal(await createFeedbackRepo(s.t.db).approve('p1', id, s.userRow.id), 'ok')
      const before = await row()
      assert.ok(!(await s.call(c, 'set_preview_url', { itemId: id, url: U, status: 'ready' })).isError)
      const after = await row()
      assert.equal(after.preview_status, 'ready')
      assert.equal(after.updated_at, before.updated_at)
      assert.equal(after.status, 'approved')
      assert.ok(after.approved_by)
      assert.match((await s.call(c, 'get_feedback', { itemId: id })).text, /Preview: https:\/\/pr-1\.preview\.example\/ \(ready\)/)
      // a new URL behaves as before
      assert.ok(!(await s.call(c, 'set_preview_url', { itemId: id, url: 'https://pr-2.preview.example/', status: 'connecting' })).isError)
      const moved = await row()
      assert.equal(moved.status, 'in_progress')
      assert.equal(moved.preview_status, 'connecting')
      // clearing clears the status
      assert.ok(!(await s.call(c, 'set_preview_url', { itemId: id, url: '', status: 'ready' })).isError)
      const cleared = await row()
      assert.equal(cleared.preview_url, null)
      assert.equal(cleared.preview_status, null)
      await c.close()
    })

    it('keeps a merge and its deployment without touching the request', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const commit = 'a'.repeat(40)
      const item = async () => ({ ...(await s.t.db.selectFrom('feedback_items').selectAll().where('id', '=', id).executeTakeFirstOrThrow()) })
      const list = async () => (await s.call(c, 'list_deployments', { projectId: 'p1' })).r.structuredContent
      assert.equal((await s.call(c, 'record_merge', { itemId: id, commit: 'a1b2c3d' })).isError, true)
      assert.match((await s.call(c, 'set_deployment', { itemId: id, release: 'github_release' })).text, /No merge commit/)
      assert.deepEqual((await s.call(c, 'record_merge', { itemId: id, commit })).r.structuredContent, { itemId: id, mergeCommit: commit })
      assert.match((await s.call(c, 'set_deployment', { itemId: id, release: 'github_release' })).text, /not Done/)
      await s.call(c, 'set_feedback_status', { itemId: id, status: 'done' })
      const before = await item()
      assert.deepEqual(await list(), { items: [{ itemId: id, mergeCommit: commit, release: null, devLive: false, productionLive: false }] })

      const set = await s.call(c, 'set_deployment', { itemId: id, release: 'github_release', devLive: true })
      assert.deepEqual(set.r.structuredContent, { firstDevLive: true, firstProductionLive: false })
      await s.call(c, 'set_deployment', { itemId: id, release: 'github_release', productionLive: false })
      assert.deepEqual(await list(), { items: [{ itemId: id, mergeCommit: commit, release: 'github_release', devLive: true, productionLive: false }] })
      assert.deepEqual(await item(), before)
      await c.close()
    })

    it('refuses deployment tools without permission, and hides other projects', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const theirs = await s.upload('p2', [pointCapture], 'Theirs [1]')
      const commit = 'b'.repeat(40)
      const count = async () => (await s.t.db.selectFrom('deployments').selectAll().execute()).length
      const { c: plain } = await s.connectClient('feedback.read feedback.write')
      assert.equal((await s.call(plain, 'record_merge', { itemId: id, commit })).isError, true)
      assert.equal((await s.call(plain, 'set_deployment', { itemId: id, release: 'push_to_main', productionLive: true })).isError, true)
      assert.ok(!(await s.call(plain, 'list_deployments', { projectId: 'p1' })).isError)
      await plain.close()
      assert.equal(await count(), 0)

      const { c } = await s.connectClient(ALL)
      const missing = (await s.call(c, 'record_merge', { itemId: 'nope', commit })).text
      assert.equal((await s.call(c, 'record_merge', { itemId: theirs, commit })).text, missing)
      assert.equal((await s.call(c, 'set_deployment', { itemId: theirs, release: 'push_to_main' })).text, missing)
      assert.equal((await s.call(c, 'list_deployments', { projectId: 'p2' })).isError, true)
      assert.equal(await count(), 0)
      await c.close()
    })

    it('reports, heartbeats and clears agent activity without touching the request', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const { createFeedbackRepo } = await import('../feedback/repo.ts')
      assert.equal(await createFeedbackRepo(s.t.db).approve('p1', id, s.userRow.id), 'ok')
      const item = () => s.t.db.selectFrom('feedback_items').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
      const row = () => s.t.db.selectFrom('agent_activity').selectAll().where('item_id', '=', id).executeTakeFirst()
      const before = { ...(await item()) }
      const position = before.updated_at

      const first = await s.call(c, 'set_agent_activity', { itemId: id, state: 'implementing', detail: 'Making the change' })
      assert.ok(!first.isError, first.text)
      const r1 = (await row())!
      assert.equal(r1.state, 'implementing')
      assert.equal(r1.detail, 'Making the change')
      assert.ok(!(await s.call(c, 'set_agent_activity', { itemId: id, state: 'implementing' })).isError)
      const r2 = (await row())!
      assert.equal(r2.since, r1.since)
      assert.ok(r2.heartbeat_at >= r1.heartbeat_at)

      // The request is untouched and the poller sees nothing.
      assert.deepEqual({ ...(await item()) }, before)
      const feed = await s.call(c, 'list_changes', { projectId: 'p1', since: position })
      assert.deepEqual((feed.r.structuredContent as { entries: unknown[] }).entries, [])

      assert.ok(!(await s.call(c, 'set_agent_activity', { itemId: id, state: 'clear' })).isError)
      assert.equal(await row(), undefined)
      assert.deepEqual({ ...(await item()) }, before)
      assert.equal((await s.t.db.selectFrom('feedback_comments').selectAll().where('kind', '=', 'comment').execute()).length, 0)
      await c.close()
    })

    it('takes a held state with its reason and time, and refuses it without them', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const row = () => s.t.db.selectFrom('agent_activity').selectAll().where('item_id', '=', id).executeTakeFirst()
      const before = await s.t.db.selectFrom('feedback_items').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
      for (const extra of [{}, { reason: 'weekly' }, { until: 5 }, { reason: 'paused', until: 5 }]) {
        assert.equal((await s.call(c, 'set_agent_activity', { itemId: id, state: 'held', ...extra })).isError, true)
      }
      assert.equal(await row(), undefined)
      assert.ok(!(await s.call(c, 'set_agent_activity', { itemId: id, state: 'held', reason: 'weekly', until: 1_800_000_000_000 })).isError)
      assert.deepEqual([(await row())!.hold_reason, (await row())!.hold_until], ['weekly', 1_800_000_000_000])
      assert.ok(!(await s.call(c, 'set_agent_activity', { itemId: id, state: 'held', reason: 'paused' })).isError)
      assert.deepEqual([(await row())!.hold_reason, (await row())!.hold_until], ['paused', null])
      assert.deepEqual(await s.t.db.selectFrom('feedback_items').selectAll().where('id', '=', id).executeTakeFirstOrThrow(), before)
      await c.close()
    })

    it('sync_usage stores the figures and returns the settings and passes, for an admin only', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const usage = { readAt: 1_800_000_000_000, fiveHour: { percent: 72, resetsAt: 1_800_000_100_000 }, weekly: { percent: 34, resetsAt: 1_800_500_000_000 } }
      const stored = async () => (await createAgentRepo(s.t.db).get('p1')).usage
      const { c: member } = await s.connectClient(ALL)
      assert.equal((await s.call(member, 'sync_usage', { projectId: 'p1', usage })).isError, true)
      assert.equal(await stored(), null)
      await member.close()

      s.t.config.adminEmails = ['admin@example.com', 'user@example.com']
      try {
        const { c } = await s.connectClient(ALL)
        const first = await s.call(c, 'sync_usage', { projectId: 'p1', usage })
        assert.deepEqual(first.r.structuredContent, { settings: { fiveHourMark: 60, aheadOfPace: 15 }, runAnyway: [] })
        assert.deepEqual(await stored(), usage)

        const go = { key: 'ok', usage: { readAt: 1_800_000_000_000, fiveHour: { percent: 10, resetsAt: 1_800_000_100_000 }, weekly: null, monthly: { percent: 100, resetsAt: 1_800_500_000_000, limited: true } } }
        assert.ok(!(await s.call(c, 'sync_usage', { projectId: 'p1', go })).isError)
        assert.deepEqual((await createAgentRepo(s.t.db).get('p1')).go, go)
        assert.ok(!(await s.call(c, 'sync_usage', { projectId: 'p1', go: { key: 'missing', usage: null } })).isError)
        assert.deepEqual(await stored(), usage)

        await s.call(c, 'set_agent_activity', { itemId: id, state: 'held', reason: 'weekly', until: 1_800_000_000_000 })
        assert.equal(await createActivityRepo(s.t.db).runAnyway(id), true)
        await createAgentRepo(s.t.db).setSettings('p1', { fiveHourMark: 80 })
        // Without figures nothing is stored over the last ones.
        const second = await s.call(c, 'sync_usage', { projectId: 'p1' })
        assert.deepEqual(second.r.structuredContent, { settings: { fiveHourMark: 80, aheadOfPace: 15 }, runAnyway: [id] })
        assert.deepEqual(await stored(), usage)

        assert.ok(!(await s.call(c, 'sync_usage', { projectId: 'p1', usage: 'unknown' })).isError)
        assert.equal(await stored(), null)
        assert.equal((await s.call(c, 'sync_usage', { projectId: 'nope' })).isError, true)
        await c.close()
        const { c: readOnly } = await s.connectClient('feedback.read feedback.write')
        assert.equal((await s.call(readOnly, 'sync_usage', { projectId: 'p1' })).isError, true)
        await readOnly.close()
      } finally {
        s.t.config.adminEmails = ['admin@example.com']
      }
    })

    it('rejects unknown states and over-long details, leaving the activity unchanged', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      await s.call(c, 'set_agent_activity', { itemId: id, state: 'testing' })
      assert.equal((await s.call(c, 'set_agent_activity', { itemId: id, state: 'dancing' })).isError, true)
      assert.equal((await s.call(c, 'set_agent_activity', { itemId: id, state: 'thinking', detail: 'x'.repeat(121) })).isError, true)
      assert.ok(!(await s.call(c, 'set_agent_activity', { itemId: id, state: 'testing', detail: 'x'.repeat(120) })).isError)
      const row = await s.t.db.selectFrom('agent_activity').selectAll().where('item_id', '=', id).executeTakeFirstOrThrow()
      assert.equal(row.state, 'testing')
      await c.close()
    })

    it('refuses to set approved through set_feedback_status', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient()
      const res = await s.call(c, 'set_feedback_status', { itemId: id, status: 'approved' })
      assert.equal(res.isError, true)
      const row = await s.t.db.selectFrom('feedback_items').select(['status', 'approved_by']).where('id', '=', id).executeTakeFirstOrThrow()
      assert.equal(row.status, 'new')
      assert.equal(row.approved_by, null)
      await c.close()
    })

    it('shows approval in the digest and the human-approved item in the feed', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const { createFeedbackRepo } = await import('../feedback/repo.ts')
      assert.equal(await createFeedbackRepo(s.t.db).approve('p1', id, s.userRow.id), 'ok')
      const digest = await s.call(c, 'get_feedback', { itemId: id })
      assert.match(digest.text, /Approved by .* on \d{4}-\d\d-\d\d \d\d:\d\d UTC/)
      const feed = await s.call(c, 'list_changes', { projectId: 'p1' })
      assert.match(feed.text, /approved/)
      assert.equal((feed.r.structuredContent as { entries: { approved: boolean }[] }).entries[0]?.approved, true)
      // Agent activity withdraws it.
      await s.call(c, 'add_comment', { itemId: id, body: 'changed it' })
      assert.doesNotMatch((await s.call(c, 'get_feedback', { itemId: id })).text, /Approved by/)
      await c.close()
    })

    it('omits earlier comments beyond the last 50 in the digest', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      for (let i = 0; i < 80; i++) {
        await s.t.db
          .insertInto('feedback_comments')
          .values({ id: `c${String(i).padStart(3, '0')}`, item_id: id, author_kind: 'user', author_user_id: s.userRow.id, author_label: 'Ada', body: `Comment number ${i}`, created_at: 1_000 + i })
          .execute()
      }
      const text = (await s.call(c, 'get_feedback', { itemId: id })).text
      assert.match(text, /\(30 earlier comments omitted\)/)
      assert.ok(text.includes('Comment number 79'))
      assert.ok(text.includes('Comment number 30'))
      assert.ok(!text.includes('Comment number 29\n'))
      // The original report is above the thread, not one of its comments.
      assert.equal(text.split('Mine [1]').length, 2)
      await c.close()
    })

    it('lists changes oldest first, paging through ties without gaps', async () => {
      const s = await setup()
      await s.bulk(120)
      const rows = await s.t.db.selectFrom('feedback_items').select(['id']).orderBy('id').execute()
      // Four items share each activity time.
      for (const [i, r] of rows.entries()) await s.t.db.updateTable('feedback_items').set({ updated_at: 5_000 + Math.floor(i / 4) }).where('id', '=', r.id).execute()
      const { c } = await s.connectClient()
      const seen: { id: string; updatedAt: number }[] = []
      let cursor: string | undefined
      let pages = 0
      do {
        const res = await s.call(c, 'list_changes', { projectId: 'p1', since: 5_000, ...(cursor ? { cursor } : {}) , limit: 50 })
        assert.ok(!res.isError, res.text)
        const sc = res.r.structuredContent as { entries: { id: string; updatedAt: number }[]; nextCursor: string | null }
        seen.push(...sc.entries)
        cursor = sc.nextCursor ?? undefined
        pages++
      } while (cursor)
      // since is exclusive: the first group (updated_at 5000, 4 items) is skipped.
      assert.equal(pages, 3)
      assert.equal(seen.length, 116)
      assert.equal(new Set(seen.map((e) => e.id)).size, 116)
      const sorted = [...seen].sort((a, b) => a.updatedAt - b.updatedAt || (a.id < b.id ? -1 : 1))
      assert.deepEqual(seen, sorted)
      assert.equal((await s.call(c, 'list_changes', { projectId: 'p1', cursor: 'garbage' })).isError, true)
      await c.close()
    })

    it('reports the latest comment author in the change feed', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      await s.t.db
        .insertInto('feedback_comments')
        .values({ id: 'h1', item_id: id, author_kind: 'user', author_user_id: s.userRow.id, author_label: 'Ada', body: 'hi', created_at: 4_242 })
        .execute()
      await s.t.db.updateTable('feedback_items').set({ updated_at: 4_242 }).where('id', '=', id).execute()
      await s.t.db.updateTable('feedback_comments').set({ created_at: 1 }).where('id', '=', id).execute() // the original report
      const res = await s.call(c, 'list_changes', { projectId: 'p1', since: 4_000 })
      const entry = (res.r.structuredContent as { entries: { id: string; latestComment: { authorKind: string; createdAt: number } }[] }).entries[0]
      assert.equal(entry?.id, id)
      assert.deepEqual(entry?.latestComment, { authorKind: 'user', createdAt: 4_242 })
      await c.close()
    })

    it('gives the pause and the models with every answer, also one with no entries', async () => {
      const s = await setup()
      const { c } = await s.connectClient(ALL)
      const agent = async (projectId = 'p1') => {
        const res = await s.call(c, 'list_changes', { projectId })
        return res.r.structuredContent as { entries: unknown[]; agent: unknown }
      }
      const choice = { provider: 'opencode_go', triageModel: 'sonnet', workModel: 'opus', goTriageModel: 'deepseek-v4.1-flash', goWorkModel: 'deepseek-v4.1-flash', claudeItems: [] as string[] }
      assert.deepEqual(await agent(), { entries: [], nextCursor: null, agent: { paused: false, ...choice } })
      await s.t.db.insertInto('agent_pause').values({ id: 1, paused_by: 'Ada', paused_at: 1 }).execute()
      assert.deepEqual((await agent()).agent, { paused: true, ...choice })
      await s.t.db.updateTable('projects').set({ work_model: 'sonnet' }).where('id', '=', 'p1').execute()
      const after = await agent()
      assert.deepEqual([after.entries, after.agent], [[], { paused: true, ...choice, workModel: 'sonnet' }])
      await c.close()
    })

    it('names the unfinished requests that continue with Claude, without any activity', async () => {
      const s = await setup()
      const id = await s.upload('p1', [pointCapture], 'Mine [1]')
      const { c } = await s.connectClient(ALL)
      const changes = async () => (await s.call(c, 'list_changes', { projectId: 'p1', since: Date.now() + 60_000 })).r.structuredContent as { entries: unknown[]; agent: { claudeItems: string[] } }
      assert.deepEqual((await changes()).agent.claudeItems, [])
      await createAgentRepo(s.t.db).continueWithClaude(id, 1)
      assert.deepEqual([(await changes()).entries, (await changes()).agent.claudeItems], [[], [id]])
      await s.t.db.updateTable('feedback_items').set({ status: 'done' }).where('id', '=', id).execute()
      assert.deepEqual((await changes()).agent.claudeItems, [])
      await c.close()
    })

    it('requires read access for list_changes', async () => {
      const s = await setup()
      const { c } = await s.connectClient('feedback.write')
      assert.equal((await s.call(c, 'list_changes', { projectId: 'p1' })).isError, true)
      await c.close()
    })
  })
})
