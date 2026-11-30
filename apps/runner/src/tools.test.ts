import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { createFileAuthProvider, login } from './auth.ts'
import { startFakeNooted } from './fake-nooted.ts'
import type { FakeNooted } from './fake-nooted.ts'
import { createNootedClient } from './nooted-client.ts'
import type { NootedClient } from './nooted-client.ts'
import { ScreenshotRefused } from './screenshot.ts'
import { createToolServer } from './tools.ts'
import type { ToolServer } from './tools.ts'

let dir: string
let fake: FakeNooted
let client: NootedClient
let fake2: FakeNooted
let client2: NootedClient
let tools: ToolServer
let captures: Array<Record<string, unknown>>
const log = { info() {}, warn() {}, error() {} }

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'runner-tools-'))
  const authFile = join(dir, 'auth.json')
  fake = await startFakeNooted()
  await login({ url: fake.mcpUrl, authFile, log: () => {}, openBrowser: async (u) => (await fetch(u), true) })
  client = createNootedClient({ url: fake.origin, provider: createFileAuthProvider({ authFile, redirectUrl: 'http://127.0.0.1/callback' }) })
  const authFile2 = join(dir, 'auth2.json')
  fake2 = await startFakeNooted()
  await login({ url: fake2.mcpUrl, authFile: authFile2, log: () => {}, openBrowser: async (u) => (await fetch(u), true) })
  client2 = createNootedClient({ url: fake2.origin, provider: createFileAuthProvider({ authFile: authFile2, redirectUrl: 'http://127.0.0.1/callback' }) })
  captures = []
  tools = createToolServer({
    log,
    screenshots: {
      async capture(a) {
        captures.push(a as unknown as Record<string, unknown>)
        if (a.target === '/upload') return a.upload!(a.itemId, new Uint8Array([1, 2, 3]))
        if (a.target.startsWith('https://evil')) throw new ScreenshotRefused("only the request's own preview can be captured")
        return 'att-9'
      },
    },
  })
  await tools.start()
})
afterEach(async () => {
  await tools.close()
  await client.close()
  await client2.close()
  await fake.close()
  await fake2.close()
  rmSync(dir, { recursive: true, force: true })
})

async function connect(url: string): Promise<Client> {
  const c = new Client({ name: 't', version: '0' })
  await c.connect(new StreamableHTTPClientTransport(new URL(url)))
  return c
}
const textOf = (r: CallToolResult) => r.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
const reg = (itemId: string, extra: Partial<Parameters<ToolServer['registerSession']>[0]> = {}) =>
  tools.registerSession({ origin: fake.origin, itemId, projectId: 'p1', client, previewOrigins: () => ['http://127.0.0.1:4901'], ...extra })

describe('tool server', () => {
  it('lists exactly read_request, comment, screenshot', async () => {
    const c = await connect(reg('a').url)
    const names = (await c.listTools()).tools.map((t) => t.name).sort()
    assert.deepEqual(names, ['comment', 'read_request', 'screenshot'])
    await c.close()
  })

  it('each session acts only on its own item', async () => {
    const a = reg('item-a')
    const b = reg('item-b')
    const ca = await connect(a.url)
    const cb = await connect(b.url)
    await ca.callTool({ name: 'read_request', arguments: {} })
    await cb.callTool({ name: 'read_request', arguments: {} })
    await ca.callTool({ name: 'comment', arguments: { body: 'hi' } })
    await cb.callTool({ name: 'comment', arguments: { body: 'yo', attachmentIds: ['x'] } })
    await ca.callTool({ name: 'screenshot', arguments: { target: '/p' } })
    // an agent-supplied itemId is ignored
    await ca.callTool({ name: 'comment', arguments: { body: 'z', itemId: 'item-b' } })
    const got = fake.calls.filter((x) => x.tool === 'get_feedback' || x.tool === 'add_comment').map((x) => `${x.tool}:${x.args.itemId}`)
    assert.deepEqual(got, ['get_feedback:item-a', 'get_feedback:item-b', 'add_comment:item-a', 'add_comment:item-b', 'add_comment:item-a'])
    assert.equal(captures[0]!.itemId, 'item-a')
    await ca.close()
    await cb.close()
  })

  it('sessions on two origins with the SAME item id each use their own origin client', async () => {
    const a = reg('same')
    const b = reg('same', { origin: fake2.origin, client: client2 })
    const ca = await connect(a.url)
    const cb = await connect(b.url)
    await ca.callTool({ name: 'comment', arguments: { body: 'to A' } })
    await cb.callTool({ name: 'read_request', arguments: {} })
    await cb.callTool({ name: 'screenshot', arguments: { target: '/upload' } })
    const tools1 = fake.calls.map((x) => x.tool)
    const tools2 = fake2.calls.map((x) => x.tool)
    assert.ok(tools1.includes('add_comment') && !tools1.includes('get_feedback'))
    assert.ok(tools2.includes('get_feedback') && !tools2.includes('add_comment'))
    assert.ok(fake2.calls.some((x) => /attach/i.test(x.tool)), 'the upload went to the second origin')
    assert.ok(!fake.calls.some((x) => /attach/i.test(x.tool)), 'and not to the first')
    await ca.close()
    await cb.close()
  })

  it('refuses a missing, wrong, other-prefix or unregistered secret with 404', async () => {
    const a = reg('a')
    const base = a.url.slice(0, a.url.indexOf('/s/'))
    const post = (path: string) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      })
    assert.equal((await post(`/s/${a.secret}/mcp`)).status, 200)
    assert.equal((await post('/mcp')).status, 404)
    assert.equal((await post('/s//mcp')).status, 404)
    assert.equal((await post('/s/nope/mcp')).status, 404)
    assert.equal((await post(`/s/${a.secret.slice(0, -1)}/mcp`)).status, 404)
    a.unregister()
    assert.equal((await post(`/s/${a.secret}/mcp`)).status, 404)
  })

  it('counts comments and calls onComment', async () => {
    let calls = 0
    const s = reg('a', { onComment: () => void calls++ })
    const c = await connect(s.url)
    const r = (await c.callTool({ name: 'comment', arguments: { body: 'one' } })) as CallToolResult
    assert.match(textOf(r), /c1/)
    await c.callTool({ name: 'comment', arguments: { body: 'two' } })
    assert.equal(s.commentCount(), 2)
    assert.equal(calls, 2)
    await c.close()
  })

  it('passes read_request content (images included) through', async () => {
    const c = await connect(reg('a').url)
    const r = (await c.callTool({ name: 'read_request', arguments: {} })) as CallToolResult
    assert.deepEqual(r.content.map((b) => b.type), ['text', 'image'])
    assert.match(textOf(r), /Digest of a/)
    await c.close()
  })

  it('turns client errors into isError results', async () => {
    const c = await connect(reg('missing').url)
    const r = (await c.callTool({ name: 'read_request', arguments: {} })) as CallToolResult
    assert.equal(r.isError, true)
    assert.match(textOf(r), /Not found/)
    await c.close()
  })

  it('returns the attachment id and refusals', async () => {
    const s = reg('a', { onComment: () => assert.fail('screenshot is not a comment') })
    const c = await connect(s.url)
    const ok = (await c.callTool({ name: 'screenshot', arguments: { target: '/pricing', viewport: { width: 390, height: 844 } } })) as CallToolResult
    assert.match(textOf(ok), /att-9/)
    assert.match(textOf(ok), /\[img1\]/)
    assert.deepEqual(captures[0]!.previewOrigins, ['http://127.0.0.1:4901'])
    const bad = (await c.callTool({ name: 'screenshot', arguments: { target: 'https://evil.example' } })) as CallToolResult
    assert.equal(bad.isError, true)
    assert.match(textOf(bad), /own preview/)
    await c.close()
  })

  it('validates comment input', async () => {
    const s = reg('a')
    const c = await connect(s.url)
    const call = (args: Record<string, unknown>) => c.callTool({ name: 'comment', arguments: args }) as Promise<CallToolResult>
    assert.equal((await call({ body: '' })).isError, true)
    assert.equal((await call({ body: 'x'.repeat(4001) })).isError, true)
    assert.equal((await call({ body: 'ok', attachmentIds: ['1', '2', '3', '4', '5'] })).isError, true)
    assert.equal((await call({ body: 'x'.repeat(4000), attachmentIds: ['1', '2', '3', '4'] })).isError, undefined)
    assert.equal(s.commentCount(), 1)
    await c.close()
  })

  it('listens on 127.0.0.1 only', async () => {
    const s = reg('a')
    assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+\/s\//)
    const { networkInterfaces } = await import('node:os')
    const other = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === 'IPv4' && !i.internal)
    if (other) await assert.rejects(fetch(`http://${other.address}:${tools.port()}/`, { signal: AbortSignal.timeout(2000) }))
  })
})
