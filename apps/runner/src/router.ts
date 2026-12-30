/**
 * The router behind a preview domain: one local HTTP server that the shared tunnel forwards everything to. It looks
 * the Host header up and passes the request, WebSockets included, to that preview's dev server on 127.0.0.1.
 */
import { createServer, request as httpRequest } from 'node:http'
import type { ClientRequest, IncomingMessage, ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'

/** Set on the router's own pages, so they can be told from an app's answers (and another runner recognised). */
export const ROUTER_HEADER = 'x-nooted-router'
/** Carries the nonce of the startup check. */
export const CHECK_HEADER = 'x-nooted-check'

export type PreviewRouter = {
  /** Listens on a free port of 127.0.0.1. Idempotent. */
  start(): Promise<void>
  /** The bound port (after start). */
  port(): number
  /** Sends `host` to the dev server on `port`. The returned function removes the route and closes its open connections. */
  register(host: string, port: number): () => void
  /** Makes `host` answer only with `nonce` (the startup check). Returns the function that removes it. */
  registerCheck(host: string, nonce: string): () => void
  /** Stops listening and destroys every connection. */
  close(): Promise<void>
}

type Route = { open: Set<() => void> } & ({ port: number } | { nonce: string })
type Headers = Record<string, string | string[]>

/**
 * On every answer. Cloudflare caches scripts, styles and images by default on a domain of one's own, which would show an
 * old preview after a change; this header is for its cache only and is not passed on to the browser.
 */
const EVERYWHERE = { 'x-robots-tag': 'noindex, nofollow', 'cloudflare-cdn-cache-control': 'no-store' }
/** Longer than cloudflared keeps an idle connection, so it never reuses one that is just being closed here. */
const KEEP_ALIVE_MS = 120_000
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']
const OWN_HEADERS = [...Object.keys(EVERYWHERE), ROUTER_HEADER, CHECK_HEADER]

const PAGES = {
  404: { marker: 'no-preview', text: 'There is no preview here.\n' },
  502: { marker: 'unavailable', text: 'The preview is not answering right now.\n' },
  400: { marker: 'bad-request', text: 'Bad request.\n' },
  501: { marker: 'bad-request', text: 'Not supported.\n' },
} as const
type PageStatus = keyof typeof PAGES

function pageHeaders(status: PageStatus): Record<string, string> {
  return {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': String(Buffer.byteLength(PAGES[status].text)),
    'cache-control': 'no-store',
    ...EVERYWHERE,
    [ROUTER_HEADER]: PAGES[status].marker,
  }
}

/** The end-to-end headers of a message, names as sent and repeated ones kept. */
function endToEnd(raw: string[], drop: string[] = []): Headers {
  const skip = new Set([...HOP_BY_HOP, ...drop])
  for (let i = 0; i < raw.length; i += 2) {
    if (raw[i]!.toLowerCase() !== 'connection') continue
    for (const token of raw[i + 1]!.split(',')) {
      const name = token.trim().toLowerCase()
      if (name && name !== 'host' && name !== 'content-length') skip.add(name)
    }
  }
  const byName = new Map<string, { name: string; values: string[] }>()
  for (let i = 0; i < raw.length; i += 2) {
    const lower = raw[i]!.toLowerCase()
    if (skip.has(lower)) continue
    const seen = byName.get(lower)
    if (seen) seen.values.push(raw[i + 1]!)
    else byName.set(lower, { name: raw[i]!, values: [raw[i + 1]!] })
  }
  const out: Headers = {}
  for (const { name, values } of byName.values()) out[name] = values.length === 1 || name.toLowerCase() === 'host' ? values[0]! : values
  return out
}

/** A response head written by hand, for upgrade requests (there is no ServerResponse for them). */
function rawHead(status: number, message: string, headers: Headers): string {
  const lines = [`HTTP/1.1 ${status} ${message}`]
  for (const [name, value] of Object.entries(headers)) for (const v of [value].flat()) lines.push(`${name}: ${v}`)
  return `${lines.join('\r\n')}\r\n\r\n`
}

const rawPage = (status: PageStatus, message: string) => rawHead(status, message, { ...pageHeaders(status), connection: 'close' }) + PAGES[status].text

const hostName = (header: string | undefined) => (header ?? '').toLowerCase().replace(/:\d*$/, '').replace(/\.$/, '')

export function createPreviewRouter(): PreviewRouter {
  const routes = new Map<string, Route>()
  const sockets = new Set<Socket>()
  let listening: Promise<void> | null = null

  function sendPage(req: IncomingMessage, res: ServerResponse, status: PageStatus): void {
    // No Date header: the 404 must be the same bytes for every unknown name.
    res.sendDate = false
    res.writeHead(status, pageHeaders(status))
    res.end(req.method === 'HEAD' ? undefined : PAGES[status].text)
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    req.on('error', () => {})
    res.on('error', () => {})
    const route = routes.get(hostName(req.headers.host))
    if (!route) return sendPage(req, res, 404)
    if ('nonce' in route) {
      res.writeHead(200, { 'cache-control': 'no-store', ...EVERYWHERE, [ROUTER_HEADER]: 'check', [CHECK_HEADER]: route.nonce })
      return void res.end(route.nonce)
    }

    const headers = endToEnd(req.rawHeaders, ['expect'])
    // Node only chunks some methods by itself, and the body must keep its framing whatever the method.
    if (/\bchunked\b/i.test(req.headers['transfer-encoding'] ?? '')) headers['transfer-encoding'] = 'chunked'
    let upstream: ClientRequest
    try {
      upstream = httpRequest({ host: '127.0.0.1', port: route.port, method: req.method, path: req.url, headers, agent: false })
    } catch {
      return sendPage(req, res, 502)
    }
    let answered = false
    const kill = () => {
      res.destroy()
      upstream.destroy()
    }
    route.open.add(kill)
    res.on('close', () => {
      route.open.delete(kill)
      if (!res.writableFinished) upstream.destroy()
    })
    const fail = () => {
      req.unpipe(upstream)
      req.resume()
      if (res.destroyed) return
      if (res.headersSent) res.destroy()
      else sendPage(req, res, 502)
    }
    upstream.on('error', () => {
      // After the answer has started its own stream reports truncation; the rest of the upload is just drained.
      if (!answered) return fail()
      req.unpipe(upstream)
      req.resume()
    })
    upstream.on('response', (up) => {
      answered = true
      up.on('error', () => res.destroy())
      up.on('close', () => {
        if (!up.complete) res.destroy()
      })
      try {
        res.writeHead(up.statusCode ?? 502, up.statusMessage, { ...endToEnd(up.rawHeaders, OWN_HEADERS), ...EVERYWHERE })
      } catch {
        upstream.destroy()
        return fail()
      }
      res.flushHeaders()
      up.pipe(res)
    })
    req.pipe(upstream)
  }

  function upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy())
    const refuse = (status: PageStatus, message: string) => void socket.end(rawPage(status, message), () => socket.destroy())
    const route = routes.get(hostName(req.headers.host))
    if (!route || 'nonce' in route) return refuse(404, 'Not Found')
    // The body of an upgrade request is not parsed, so it could not be passed on.
    if (Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding']) return refuse(501, 'Not Implemented')

    const headers = endToEnd(req.rawHeaders, ['expect', 'content-length'])
    headers.Connection = 'Upgrade'
    headers.Upgrade = req.headers.upgrade ?? 'websocket'
    let upstream: ClientRequest
    try {
      upstream = httpRequest({ host: '127.0.0.1', port: route.port, method: req.method, path: req.url, headers, agent: false })
    } catch {
      return refuse(502, 'Bad Gateway')
    }
    let other: Duplex | null = null
    let answered = false
    const kill = () => {
      socket.destroy()
      upstream.destroy()
      other?.destroy()
    }
    route.open.add(kill)
    const forget = () => {
      if (socket.destroyed && (other?.destroyed ?? true)) route.open.delete(kill)
    }
    socket.on('close', () => {
      if (!other) upstream.destroy()
      forget()
    })
    upstream.on('error', () => {
      if (answered) socket.destroy()
      else if (!socket.destroyed) refuse(502, 'Bad Gateway')
    })
    upstream.on('upgrade', (up, upSocket, upHead) => {
      answered = true
      other = upSocket
      /** Lets what is already buffered go out before closing. */
      const finish = (s: Duplex) => {
        if (!s.destroyed) s.end(() => s.destroy())
      }
      upSocket.on('error', () => socket.destroy())
      socket.on('error', () => upSocket.destroy())
      upSocket.on('close', () => {
        finish(socket)
        forget()
      })
      socket.on('close', () => finish(upSocket))
      if (socket.destroyed) return void upSocket.destroy()
      for (const s of [socket, upSocket] as Socket[]) {
        s.setTimeout(0)
        s.setNoDelay(true)
        s.setKeepAlive(true)
      }
      socket.write(
        rawHead(101, up.statusMessage || 'Switching Protocols', {
          ...endToEnd(up.rawHeaders, OWN_HEADERS),
          Connection: 'Upgrade',
          Upgrade: up.headers.upgrade ?? String(headers.Upgrade),
          ...EVERYWHERE,
        }),
        'latin1',
      )
      if (upHead.length) socket.write(upHead)
      if (head.length) upSocket.write(head)
      socket.pipe(upSocket)
      upSocket.pipe(socket)
    })
    // The dev server declined to upgrade: pass its answer on and close.
    upstream.on('response', (up) => {
      answered = true
      up.on('error', () => socket.destroy())
      up.on('close', () => {
        if (!up.complete) socket.destroy()
      })
      socket.write(
        rawHead(up.statusCode ?? 502, up.statusMessage ?? '', { ...endToEnd(up.rawHeaders, OWN_HEADERS), ...EVERYWHERE, connection: 'close' }),
        'latin1',
      )
      socket.on('finish', () => socket.destroy())
      up.pipe(socket)
    })
    upstream.end()
  }

  // No limit on how long a request may take to arrive: a large upload over a slow line is fine.
  const server = createServer({ requestTimeout: 0, keepAliveTimeout: KEEP_ALIVE_MS }, handle)
  server.on('checkExpectation', handle)
  server.on('upgrade', upgrade)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.on('close', () => sockets.delete(socket))
  })
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end(rawPage(400, 'Bad Request'), () => socket.destroy())
    else socket.destroy()
  })

  function drop(host: string, route: Route): void {
    if (routes.get(host) !== route) return
    routes.delete(host)
    for (const kill of route.open) kill()
    route.open.clear()
  }

  function add(host: string, route: Route): () => void {
    const key = host.toLowerCase()
    const before = routes.get(key)
    if (before) drop(key, before)
    routes.set(key, route)
    return () => drop(key, route)
  }

  return {
    start() {
      return (listening ??= new Promise<void>((resolve, reject) => {
        const failed = (err: Error) => {
          listening = null
          reject(err)
        }
        server.once('error', failed)
        server.listen(0, '127.0.0.1', () => {
          server.off('error', failed)
          server.on('error', () => {})
          resolve()
        })
      }))
    },
    port() {
      const address = server.address() as AddressInfo | null
      if (!address) throw new Error('The preview router is not listening')
      return address.port
    },
    register: (host, port) => add(host, { port, open: new Set() }),
    registerCheck: (host, nonce) => add(host, { nonce, open: new Set() }),
    async close() {
      for (const [host, route] of routes) drop(host, route)
      if (!server.listening) return
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      // Upgraded connections are no longer the server's to close.
      for (const s of sockets) s.destroy()
      await closed
      listening = null
    },
  }
}
