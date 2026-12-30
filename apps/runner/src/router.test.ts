import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, request } from 'node:http'
import type { IncomingMessage, RequestListener, Server } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import { afterEach, describe, it } from 'node:test'
import { createPreviewRouter, type PreviewRouter } from './router.ts'

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function until(what: string, cond: () => boolean) {
  for (let i = 0; i < 400 && !cond(); i++) await new Promise((r) => setTimeout(r, 10))
  assert.ok(cond(), `timed out waiting for: ${what}`)
}

async function router(): Promise<PreviewRouter> {
  const r = createPreviewRouter()
  await r.start()
  cleanups.push(() => r.close())
  return r
}

async function devServer(handler: RequestListener, onUpgrade?: (req: IncomingMessage, socket: Socket, head: Buffer) => void) {
  const server: Server = createServer(handler)
  const sockets = new Set<Socket>()
  server.on('connection', (s) => {
    sockets.add(s)
    s.on('error', () => {})
    s.on('close', () => sockets.delete(s))
  })
  if (onUpgrade) server.on('upgrade', onUpgrade)
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  cleanups.push(async () => {
    for (const s of sockets) s.destroy()
    await new Promise((r) => server.close(r))
  })
  return { port: (server.address() as AddressInfo).port, sockets }
}

type Answer = { status: number; headers: IncomingMessage['headers']; body: string }

function get(r: PreviewRouter, host: string, opts: { path?: string; method?: string; headers?: Record<string, string>; body?: string[] } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port: r.port(), path: opts.path ?? '/', method: opts.method ?? 'GET', headers: { host, ...opts.headers }, agent: false },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (c) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
        res.on('error', reject)
      },
    )
    req.on('error', reject)
    for (const chunk of opts.body ?? []) req.write(chunk)
    req.end()
  })
}

/** Sends raw bytes and collects everything until the connection closes. */
function raw(r: PreviewRouter, text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let out = ''
    const s = connect(r.port(), '127.0.0.1', () => s.write(text))
    s.setEncoding('latin1')
    s.on('data', (c) => (out += c))
    s.on('close', () => resolve(out))
    s.on('error', reject)
  })
}

const upgradeRequest = (host: string, extra = '') => `GET /socket?a=1 HTTP/1.1\r\nHost: ${host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n${extra}`

const accept = (key: string) => createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')

/** A WebSocket server that echoes bytes (frames are passed through unread) and greets in the same packet as the 101. */
function echoUpgrade(seen: { url?: string; headers?: IncomingMessage['headers'] }) {
  return (req: IncomingMessage, socket: Socket, head: Buffer) => {
    seen.url = req.url
    seen.headers = req.headers
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept(req.headers['sec-websocket-key'] as string)}\r\n\r\nhello;`)
    if (head.length) socket.write(head)
    socket.on('data', (c) => socket.write(c))
    socket.on('end', () => socket.end())
    socket.on('error', () => {})
  }
}

function openUpgrade(r: PreviewRouter, host: string, extra = '') {
  const state = { out: '', closed: false }
  const s = connect(r.port(), '127.0.0.1', () => s.write(upgradeRequest(host, extra)))
  s.setEncoding('latin1')
  s.on('data', (c) => (state.out += c))
  s.on('close', () => (state.closed = true))
  s.on('error', () => {})
  cleanups.push(() => void s.destroy())
  return { socket: s, state }
}

describe('preview router', () => {
  it('passes method, path, Host and body unchanged, drops hop-by-hop headers and marks answers noindex', async () => {
    let seen: { method?: string; url?: string; headers?: IncomingMessage['headers']; body?: string } = {}
    const dev = await devServer((req, res) => {
      let body = ''
      req.on('data', (c) => (body += c))
      req.on('end', () => {
        seen = { method: req.method, url: req.url, headers: req.headers, body }
        res.writeHead(201, { 'x-robots-tag': 'all', 'cloudflare-cdn-cache-control': 'max-age=60', 'set-cookie': ['a=1', 'b=2'], 'x-app': 'yes', connection: 'x-private', 'x-private': '1' })
        res.end('made')
      })
    })
    const r = await router()
    r.register('nooted-abc.example.com', dev.port)
    const res = await get(r, 'NOOTED-abc.Example.com:443', {
      method: 'DELETE',
      path: '/a%20b/?q=1&q=2',
      headers: { origin: 'https://nooted-abc.example.com', connection: 'keep-alive, x-hop', 'x-hop': '1', 'transfer-encoding': 'chunked', te: 'trailers' },
      body: ['part one, ', 'part two'],
    })
    assert.equal(seen.method, 'DELETE')
    assert.equal(seen.url, '/a%20b/?q=1&q=2')
    assert.equal(seen.body, 'part one, part two')
    assert.equal(seen.headers!.host, 'NOOTED-abc.Example.com:443')
    assert.equal(seen.headers!.origin, 'https://nooted-abc.example.com')
    assert.equal(seen.headers!['x-hop'], undefined)
    assert.equal(seen.headers!.te, undefined)
    assert.equal(res.status, 201)
    assert.equal(res.body, 'made')
    assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow')
    assert.equal(res.headers['cloudflare-cdn-cache-control'], 'no-store')
    assert.deepEqual(res.headers['set-cookie'], ['a=1', 'b=2'])
    assert.equal(res.headers['x-app'], 'yes')
    assert.equal(res.headers['x-private'], undefined)
  })

  it('streams both ways without waiting for the end', async () => {
    let finish = () => {}
    const dev = await devServer((req, res) => {
      req.once('data', (c) => {
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        res.write(`data: got ${c}\n\n`)
        finish = () => res.end()
      })
    })
    const r = await router()
    r.register('a.example.com', dev.port)
    let out = ''
    let ended = false
    const req = request({ host: '127.0.0.1', port: r.port(), method: 'POST', headers: { host: 'a.example.com' }, agent: false }, (res) => {
      res.on('data', (c) => (out += c))
      res.on('end', () => (ended = true))
    })
    req.write('first')
    await until('the first event', () => out.includes('got first'))
    assert.equal(ended, false)
    req.end()
    finish()
    await until('the end', () => ended)
  })

  it('answers every unknown name, never used or finished, with the same bytes', async () => {
    let hits = 0
    const dev = await devServer((_q, s) => void (hits++, s.end('app')))
    const r = await router()
    const remove = r.register('gone.example.com', dev.port)
    assert.equal((await get(r, 'gone.example.com')).body, 'app')
    remove()
    const req = (host: string) => `GET / HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`
    const never = await raw(r, req('never.example.com'))
    assert.equal(await raw(r, req('gone.example.com')), never)
    assert.match(never, /^HTTP\/1\.1 404 /)
    assert.match(never, /x-robots-tag: noindex, nofollow/i)
    assert.match(never, /x-nooted-router: no-preview/i)
    assert.doesNotMatch(never, /\r\ndate:/i)
    const upgraded = await raw(r, upgradeRequest('never.example.com'))
    assert.equal(await raw(r, upgradeRequest('gone.example.com')), upgraded)
    assert.match(upgraded, /^HTTP\/1\.1 404 [\s\S]*x-robots-tag: noindex, nofollow/i)
    assert.equal(hits, 1, 'no dev server is contacted for an unknown name')
  })

  it('answers 502 when the dev server is down, leaving other previews alone', async () => {
    const down = await devServer((_q, s) => s.end())
    const up = await devServer((_q, s) => s.end('fine'))
    const r = await router()
    r.register('down.example.com', down.port)
    r.register('up.example.com', up.port)
    await cleanups.splice(cleanups.length - 3, 1)[0]!() // close the first dev server
    const res = await get(r, 'down.example.com')
    assert.equal(res.status, 502)
    assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow')
    assert.equal(res.headers['x-nooted-router'], 'unavailable')
    assert.match(await raw(r, upgradeRequest('down.example.com')), /^HTTP\/1\.1 502 /)
    assert.equal((await get(r, 'up.example.com')).body, 'fine')
  })

  it('closes the dev server side when the client aborts, and the client side when the dev server does', async () => {
    let aborted = false
    let kill = () => {}
    const dev = await devServer((req, res) => {
      res.on('close', () => (aborted = !res.writableFinished))
      res.writeHead(200)
      res.write('start')
      kill = () => res.socket!.resetAndDestroy()
    })
    const r = await router()
    r.register('a.example.com', dev.port)
    const open = () =>
      new Promise<{ res: IncomingMessage; destroy: () => void }>((resolve) => {
        const req = request({ host: '127.0.0.1', port: r.port(), headers: { host: 'a.example.com' }, agent: false }, (res) => {
          res.on('error', () => {})
          res.once('data', () => resolve({ res, destroy: () => req.destroy() }))
        })
        req.on('error', () => {})
        req.end()
      })
    ;(await open()).destroy()
    await until('the dev server to see the abort', () => aborted)
    const second = await open()
    let closed = false
    second.res.on('close', () => (closed = true))
    kill()
    await until('the client to be cut off', () => closed)
    assert.equal(second.res.complete, false, 'a truncated answer must not look finished')
  })

  it('survives a client that aborts while uploading', async () => {
    let got = ''
    let gone = false
    const dev = await devServer((req, res) => {
      req.on('data', (c) => (got += c))
      req.on('error', () => {})
      req.on('close', () => (gone = !req.complete))
      if (req.method === 'GET') res.end('ok')
    })
    const r = await router()
    r.register('a.example.com', dev.port)
    const s = connect(r.port(), '127.0.0.1', () => s.write('POST / HTTP/1.1\r\nHost: a.example.com\r\nContent-Length: 100\r\n\r\nabc'))
    s.on('error', () => {})
    await until('the upload to start', () => got === 'abc')
    s.resetAndDestroy()
    await until('the dev server to see the abort', () => gone)
    assert.equal((await get(r, 'a.example.com')).body, 'ok')
  })

  it('passes a WebSocket upgrade through, including bytes sent with the handshake', async () => {
    const seen: { url?: string; headers?: IncomingMessage['headers'] } = {}
    const dev = await devServer((_q, s) => s.end(), echoUpgrade(seen))
    const r = await router()
    r.register('a.example.com', dev.port)
    const c = openUpgrade(r, 'a.example.com', 'early;')
    await until('the greeting and the early bytes', () => c.state.out.includes('hello;') && c.state.out.includes('early;'))
    c.socket.write('ping;')
    await until('the echo', () => c.state.out.includes('ping;'))
    assert.match(c.state.out, /^HTTP\/1\.1 101 /)
    assert.match(c.state.out, /x-robots-tag: noindex, nofollow/i)
    assert.match(c.state.out, /sec-websocket-accept: s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/i)
    assert.equal(seen.url, '/socket?a=1')
    assert.equal(seen.headers!.host, 'a.example.com')
    assert.equal(seen.headers!.upgrade, 'websocket')
    // The client going away closes the dev server's side.
    c.socket.destroy()
    await until('the dev server side to close', () => dev.sockets.size === 0)
    // And a reset from either side is not an error for the router.
    const d = openUpgrade(r, 'a.example.com')
    await until('connected', () => d.state.out.includes('hello;'))
    for (const s of dev.sockets) s.resetAndDestroy()
    await until('the client side to close', () => d.state.closed)
    const e = openUpgrade(r, 'a.example.com')
    await until('connected', () => e.state.out.includes('hello;'))
    e.socket.resetAndDestroy()
    await until('the dev server side to close', () => dev.sockets.size === 0)
  })

  it('passes on the answer of a dev server that does not upgrade', async () => {
    const dev = await devServer(
      (_q, s) => s.end(),
      (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 6\r\nX-Why: origin\r\n\r\ndenied'),
    )
    const r = await router()
    r.register('a.example.com', dev.port)
    const out = await raw(r, upgradeRequest('a.example.com'))
    assert.match(out, /^HTTP\/1\.1 403 Forbidden\r\n/)
    assert.match(out, /X-Why: origin/)
    assert.match(out, /x-robots-tag: noindex, nofollow/i)
    assert.match(out, /\r\n\r\ndenied$/)
  })

  it('closes a preview\'s open WebSockets and streams when it is removed, and only that preview\'s', async () => {
    const dev = await devServer((_q, s) => void s.write('tick'), echoUpgrade({}))
    const r = await router()
    const remove = r.register('a.example.com', dev.port)
    r.register('b.example.com', dev.port)
    const a = openUpgrade(r, 'a.example.com')
    const b = openUpgrade(r, 'b.example.com')
    let streamClosed = false
    let streaming = false
    const req = request({ host: '127.0.0.1', port: r.port(), headers: { host: 'a.example.com' }, agent: false }, (res) => {
      res.on('error', () => {})
      res.on('data', () => (streaming = true))
      res.on('close', () => (streamClosed = true))
    })
    req.on('error', () => {})
    req.end()
    await until('everything open', () => a.state.out.includes('hello;') && b.state.out.includes('hello;') && streaming)
    remove()
    await until('the removed preview to be cut off', () => a.state.closed && streamClosed)
    b.socket.write('still;')
    await until('the other preview to work', () => b.state.out.includes('still;'))
  })

  it('answers the check name with its nonce, and closes with sockets open', async () => {
    const dev = await devServer((_q, s) => void s.write('tick'), echoUpgrade({}))
    const r = createPreviewRouter()
    await r.start()
    const remove = r.registerCheck('nooted-check.example.com', 'n0nce')
    const res = await get(r, 'nooted-check.example.com')
    assert.equal(res.body, 'n0nce')
    assert.equal(res.headers['x-nooted-check'], 'n0nce')
    assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow')
    remove()
    assert.equal((await get(r, 'nooted-check.example.com')).status, 404)
    r.register('a.example.com', dev.port)
    const c = openUpgrade(r, 'a.example.com')
    await until('connected', () => c.state.out.includes('hello;'))
    const idle = connect(r.port(), '127.0.0.1')
    idle.on('error', () => {})
    await new Promise((res) => idle.once('connect', res))
    await r.close()
    await until('sockets closed', () => c.state.closed)
    idle.destroy()
  })

  it('listens on the loopback address only', async () => {
    const r = await router()
    const outcome = await new Promise<string>((resolve) => {
      const s = connect(r.port(), '127.0.0.2')
      s.on('connect', () => resolve('connected'))
      s.on('error', () => resolve('refused'))
    })
    assert.equal(outcome, 'refused')
  })
})
