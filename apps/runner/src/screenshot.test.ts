import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { before, describe, it } from 'node:test'
import {
  MAX_IMAGE_BYTES,
  ScreenshotRefused,
  clampViewport,
  createBrowserManager,
  createScreenshotService,
  encodeWithinLimit,
  isAllowedUrl,
  resolveTarget,
} from './screenshot.ts'

const O = ['http://127.0.0.1:4901']

describe('resolveTarget', () => {
  const ok: Array<[string, string]> = [
    ['/pricing', 'http://127.0.0.1:4901/pricing'],
    ['pricing?x=1', 'http://127.0.0.1:4901/pricing?x=1'],
    ['http://127.0.0.1:4901/a#b', 'http://127.0.0.1:4901/a#b'],
  ]
  for (const [t, want] of ok) it(`allows ${t}`, () => assert.equal(resolveTarget(t, O).toString(), want))

  const refused = [
    'http://localhost:4901/',
    'http://127.0.0.1:4902/',
    'https://127.0.0.1:4901/',
    'https://example.com',
    'http://user:pw@127.0.0.1:4901/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '//example.com/x',
    '/\\example.com',
    '',
  ]
  for (const t of refused) it(`refuses ${JSON.stringify(t)}`, () => assert.throws(() => resolveTarget(t, O), ScreenshotRefused))

  it('joins a path to the first origin and allows a tunnel origin by exact match', () => {
    const origins = ['http://127.0.0.1:4901', 'https://abc.trycloudflare.com']
    assert.equal(resolveTarget('/x', origins).origin, 'http://127.0.0.1:4901')
    assert.equal(resolveTarget('https://abc.trycloudflare.com/y', origins).pathname, '/y')
    assert.throws(() => resolveTarget('https://evil.trycloudflare.com/y', origins), /own preview/)
  })
  it('refuses when there is no preview', () => assert.throws(() => resolveTarget('/x', []), ScreenshotRefused))
})

describe('isAllowedUrl (redirect checks)', () => {
  it('stays in the allowed set', () => {
    assert.equal(isAllowedUrl('http://127.0.0.1:4901/next', O), true)
    assert.equal(isAllowedUrl('http://127.0.0.1:4902/next', O), false)
    assert.equal(isAllowedUrl('https://example.com/', O), false)
    assert.equal(isAllowedUrl('file:///x', O), false)
  })
})

describe('clampViewport', () => {
  it('defaults and clamps', () => {
    assert.deepEqual(clampViewport(), { width: 1280, height: 800 })
    assert.deepEqual(clampViewport({ width: 10, height: 99999 }), { width: 320, height: 1600 })
    assert.deepEqual(clampViewport({ width: 5000, height: 100 }), { width: 1920, height: 320 })
  })
})

describe('encodeWithinLimit', () => {
  it('falls back from PNG to JPEG qualities', async () => {
    const tried: string[] = []
    const r = await encodeWithinLimit(async (e) => {
      tried.push(e.type === 'png' ? 'png' : `jpeg${e.quality}`)
      return new Uint8Array(e.type === 'png' ? 3000 : e.quality === 85 ? 2500 : 900)
    }, 1000)
    assert.deepEqual(tried, ['png', 'jpeg85', 'jpeg70'])
    assert.deepEqual(r.encoding, { type: 'jpeg', quality: 70 })
  })
  it('stops at the first that fits', async () => {
    const r = await encodeWithinLimit(async (e) => new Uint8Array(e.type === 'png' ? 5000 : 10), 1000)
    assert.deepEqual(r.encoding, { type: 'jpeg', quality: 85 })
  })
  it('throws too large', async () => {
    await assert.rejects(encodeWithinLimit(async () => new Uint8Array(MAX_IMAGE_BYTES + 1)), /too large/)
  })
})

describe('service with a fake page', () => {
  function fakeBrowser(opts: { navigateTo?: string; status?: number; title?: string; password?: boolean }) {
    const state = { aborted: false, uploaded: 0 }
    let handler: ((route: unknown) => Promise<void>) | undefined
    let url = ''
    const page = {
      mainFrame: () => 'main',
      route: async (_p: string, h: typeof handler) => void (handler = h),
      goto: async (u: string) => {
        url = opts.navigateTo ?? u
        const route = {
          request: () => ({ isNavigationRequest: () => true, frame: () => 'main', url: () => url }),
          abort: async () => void (state.aborted = true),
          continue: async () => {},
        }
        await handler!(route)
        if (state.aborted) throw new Error('net::ERR_BLOCKED_BY_CLIENT')
        return { status: () => opts.status ?? 200 }
      },
      title: async () => opts.title ?? 'Home',
      locator: () => ({ count: async () => (opts.password ? 1 : 0) }),
      url: () => url,
      waitForTimeout: async () => {},
      screenshot: async () => new Uint8Array([1, 2, 3]),
    }
    const browser = { newContext: async () => ({ newPage: async () => page, close: async () => {} }) }
    return { state, manager: { isAvailable: () => true, withBrowser: async <T,>(fn: (b: never) => Promise<T>) => fn(browser as never) } }
  }

  it('uploads allowed captures', async () => {
    const { manager, state } = fakeBrowser({})
    const svc = createScreenshotService({ browser: manager, upload: async (id, b) => (state.uploaded++, `${id}-${b.length}`), settleMs: 0 })
    const r = await svc.capture({ itemId: 'i', target: '/x', previewOrigins: O })
    assert.deepEqual(r, { id: 'i-3', requested: '/x', finalUrl: `${O[0]}/x`, status: 200, title: 'Home', warnings: [] })
  })
  it('warns when the page redirected, looks like a sign-in page or answered an error', async () => {
    const run = async (o: Parameters<typeof fakeBrowser>[0], target = '/explore') => {
      const { manager } = fakeBrowser(o)
      return createScreenshotService({ browser: manager, upload: async () => 'a', settleMs: 0 }).capture({ itemId: 'i', target, previewOrigins: O })
    }
    const redirected = await run({ navigateTo: `${O[0]}/login`, password: true })
    assert.deepEqual(redirected.warnings, ['asked for /explore but the page ended on /login', 'looks like a sign-in page'])
    assert.deepEqual((await run({ password: true })).warnings, ['looks like a sign-in page'])
    assert.deepEqual((await run({ navigateTo: `${O[0]}/explore/?x=1` })).warnings, [], 'trailing slash and query are ignored')
    assert.deepEqual((await run({ status: 500 })).warnings, ['the page answered HTTP 500'])
    assert.deepEqual((await run({ navigateTo: `${O[0]}/sso/start` })).warnings.slice(1), ['looks like a sign-in page'])
    assert.deepEqual((await run({}, '/login')).warnings, ['looks like a sign-in page'])
  })
  it('sanitizes a hostile page title', async () => {
    const { manager } = fakeBrowser({ title: `# Pwn\n\n[img1] \`rm\` "quoted"\u0007${'A'.repeat(300)}` })
    const r = await createScreenshotService({ browser: manager, upload: async () => 'a', settleMs: 0 }).capture({ itemId: 'i', target: '/', previewOrigins: O })
    assert.ok(r.title.length <= 80)
    assert.doesNotMatch(r.title, /[\n\r\u0007`"[\]]/)
    assert.ok(r.title.endsWith('…'))
    assert.deepEqual(r.warnings, [])
  })
  it('aborts a redirect off the allowed origins and uploads nothing', async () => {
    const { manager, state } = fakeBrowser({ navigateTo: 'https://example.com/' })
    const svc = createScreenshotService({ browser: manager, upload: async () => (state.uploaded++, 'x'), settleMs: 0 })
    await assert.rejects(svc.capture({ itemId: 'i', target: '/x', previewOrigins: O }), /own preview/)
    assert.equal(state.aborted, true)
    assert.equal(state.uploaded, 0)
  })
  it('refuses other origins before touching the browser', async () => {
    const svc = createScreenshotService({
      browser: { isAvailable: () => true, withBrowser: async () => assert.fail('no browser') },
      upload: async () => assert.fail('no upload'),
    })
    await assert.rejects(svc.capture({ itemId: 'i', target: 'https://example.com', previewOrigins: O }), ScreenshotRefused)
  })
})

describe('real browser', () => {
  const manager = createBrowserManager({ idleMs: 100, log: () => {} })
  let available = false
  before(async () => {
    available = await manager.withBrowser(async () => true).catch(() => false)
  })
  it('captures a local page as PNG', async (t) => {
    if (!available) return t.skip('no Chromium installed')
    const server = createServer((req, res) => {
      if (req.url === '/redir') return void res.writeHead(302, { location: 'http://example.invalid/' }).end()
      if (req.url === '/explore') return void res.writeHead(302, { location: '/login' }).end()
      if (req.url === '/login') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Sign in</title><input type="password">')
      if (req.url === '/boom') return void res.writeHead(500, { 'content-type': 'text/html' }).end('<title>Oops</title>fail')
      res.writeHead(200, { 'content-type': 'text/html' }).end('<h1 id="h">hello</h1><div style="height:3000px"></div>')
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    try {
      const got: Uint8Array[] = []
      const svc = createScreenshotService({ browser: manager, upload: async (_i, b) => (got.push(b), 'att'), settleMs: 50 })
      const sig = [0x89, 0x50, 0x4e, 0x47]
      const first = await svc.capture({ itemId: 'i', target: '/', viewport: { width: 390, height: 844 }, previewOrigins: [origin] })
      assert.deepEqual({ ...first, finalUrl: undefined }, { id: 'att', requested: '/', finalUrl: undefined, status: 200, title: '', warnings: [] })
      assert.deepEqual([...got[0]!.slice(0, 4)], sig)
      await svc.capture({ itemId: 'i', target: '/', fullPage: true, previewOrigins: [origin] })
      assert.deepEqual([...got[1]!.slice(0, 4)], sig)
      await svc.capture({ itemId: 'i', target: '/', selector: '#h', previewOrigins: [origin] })
      assert.deepEqual([...got[2]!.slice(0, 4)], sig)
      await assert.rejects(svc.capture({ itemId: 'i', target: '/redir', previewOrigins: [origin] }), ScreenshotRefused)
      const login = await svc.capture({ itemId: 'i', target: '/explore', previewOrigins: [origin] })
      assert.equal(login.finalUrl, `${origin}/login`)
      assert.equal(login.title, 'Sign in')
      assert.deepEqual(login.warnings, ['asked for /explore but the page ended on /login', 'looks like a sign-in page'])
      assert.deepEqual((await svc.capture({ itemId: 'i', target: '/boom', previewOrigins: [origin] })).warnings, ['the page answered HTTP 500'])
      assert.equal(got.length, 5)
    } finally {
      server.closeAllConnections()
      server.close()
      await manager.close()
    }
  })
})
