import { ROUTER_HEADER } from './router.ts'

/**
 * Is a Cloudflare tunnel actually answering? cloudflared prints the URL before the tunnel has connected, and until
 * it has, Cloudflare answers with its own error page (typically HTTP 530 / "error code: 1033").
 */

export type TunnelAnswer = { kind: 'answer'; status: number; headers: Record<string, string>; text: string } | { kind: 'error'; message: string; code?: string }

/** What a probe of a tunnel URL means. */
export type TunnelVerdict = 'up' | 'not_connected' | 'unreachable'

const NOT_CONNECTED_BODY = /error code: 1033|Cloudflare Tunnel error/i

/**
 * Rules: an HTTP 530, or a 502/503/504 that carries Cloudflare's headers (`cf-ray` or `server: cloudflare`), or any
 * error status whose body contains "error code: 1033" / "Cloudflare Tunnel error" means "not connected yet".
 * The "no preview here" and "not answering" pages of a runner's router (preview domain) are not the app either.
 * Any other HTTP answer (even a 404 or 500 from the app itself) means the tunnel is up. A failed request is "unreachable".
 */
export function classifyTunnelAnswer(a: TunnelAnswer): TunnelVerdict {
  if (a.kind === 'error') return 'unreachable'
  if (a.status === 530) return 'not_connected'
  const router = a.headers[ROUTER_HEADER]
  if (router === 'no-preview' || router === 'unavailable') return 'not_connected'
  const fromCloudflare = 'cf-ray' in a.headers || /cloudflare/i.test(a.headers.server ?? '')
  if ((a.status === 502 || a.status === 503 || a.status === 504) && fromCloudflare) return 'not_connected'
  if (a.status >= 400 && NOT_CONNECTED_BODY.test(a.text)) return 'not_connected'
  return 'up'
}

/** One GET of `url` with a short timeout. Never throws. Reads at most the first 4 KB of an error body. */
export async function probeUrl(fetchFn: typeof fetch, url: string, timeoutMs = 2000, signal?: AbortSignal): Promise<TunnelAnswer> {
  try {
    const timeout = AbortSignal.timeout(timeoutMs)
    const res = await fetchFn(url, { method: 'GET', redirect: 'manual', signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
    const headers: Record<string, string> = {}
    res.headers.forEach((v, k) => void (headers[k.toLowerCase()] = v))
    let text = ''
    if (res.status >= 400) text = (await res.text().catch(() => '')).slice(0, 4096)
    else await res.body?.cancel().catch(() => {})
    return { kind: 'answer', status: res.status, headers, text }
  } catch (e) {
    // fetch says only "fetch failed"; the reason (ENOTFOUND, a certificate error) is in the cause.
    const code = (e as { cause?: { code?: unknown } } | null)?.cause?.code
    return { kind: 'error', message: e instanceof Error ? e.message : String(e), ...(typeof code === 'string' ? { code } : {}) }
  }
}

export type WaitForTunnelOptions = {
  url: string
  fetch?: typeof fetch
  /** Pause between attempts; must resolve early (or reject is fine) when `signal` aborts. Default: an abortable timer. */
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  signal?: AbortSignal
  /** Give up after this long (default 90 s). Counted both by the clock and by the pauses taken. */
  timeoutMs?: number
  intervalMs?: number
  attemptTimeoutMs?: number
}

/** Polls until the tunnel answers. 'timeout' means it never did within timeoutMs; 'cancelled' that `signal` aborted. */
export async function waitForTunnel(o: WaitForTunnelOptions): Promise<'ready' | 'timeout' | 'cancelled'> {
  const fetchFn = o.fetch ?? fetch
  const now = o.now ?? Date.now
  const timeoutMs = o.timeoutMs ?? 90_000
  const intervalMs = o.intervalMs ?? 1500
  const signal = o.signal
  const abortableSleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) return resolve()
      const t = setTimeout(done, ms)
      function done() {
        clearTimeout(t)
        signal?.removeEventListener('abort', done)
        resolve()
      }
      signal?.addEventListener('abort', done, { once: true })
    })
  const sleep = o.sleep ?? abortableSleep
  const cancelled = new Promise<'cancelled'>((resolve) => {
    if (signal?.aborted) resolve('cancelled')
    else signal?.addEventListener('abort', () => resolve('cancelled'), { once: true })
  })
  const start = now()
  let paused = 0
  for (;;) {
    if (signal?.aborted) return 'cancelled'
    const answer = await Promise.race([probeUrl(fetchFn, o.url, o.attemptTimeoutMs ?? 2000), cancelled])
    if (answer === 'cancelled' || signal?.aborted) return 'cancelled'
    if (classifyTunnelAnswer(answer) === 'up') return 'ready'
    if (paused >= timeoutMs || now() - start >= timeoutMs) return 'timeout'
    await sleep(intervalMs)
    paused += intervalMs
  }
}
