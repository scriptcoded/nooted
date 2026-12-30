/** Preview addresses on a domain the user owns: the tunnel's credentials, the host names and the reachability check. */
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHECK_HEADER, ROUTER_HEADER, type PreviewRouter } from './router.ts'
import type { StateStore } from './state.ts'
import { classifyTunnelAnswer, probeUrl, type TunnelAnswer } from './tunnel-ready.ts'

/** Log folder of the shared tunnel, next to the per-request ones. */
export const SHARED_LOG_ID = 'preview-domain'
export const sharedTunnelLog = (logDir: string) => join(logDir, SHARED_LOG_ID, 'tunnel.log')

/**
 * The tunnel id in a named tunnel's credentials file. Errors never quote the file: it holds the tunnel's secret.
 */
export function readTunnelId(file: string): string {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (err) {
    throw new Error(`cannot be read (${(err as NodeJS.ErrnoException).code ?? 'error'})`)
  }
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    throw new Error('is not valid JSON')
  }
  const id = (json as { TunnelID?: unknown } | null)?.TunnelID
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('has no tunnel id (TunnelID); use the file written by `cloudflared tunnel create`')
  }
  return id
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

/** `nooted-` plus 128 random bits as 26 characters of lowercase base32 (safe in case-insensitive names). */
export function previewName(random: (n: number) => Uint8Array = randomBytes): string {
  let bits = 0
  let value = 0
  let out = ''
  for (const byte of random(16)) {
    value = ((value << 8) | byte) & 0xffff
    bits += 8
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31]
      bits -= 5
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31]
  return `nooted-${out}`
}

/**
 * The request's host name under `domain`, made and saved on first use. undefined without a preview domain. A name
 * under a domain that is no longer configured is replaced.
 */
export function previewHostFor(state: Pick<StateStore, 'get' | 'update' | 'save'>, domain: string | undefined, key: string): string | undefined {
  const request = state.get(key)
  if (!domain || !request) return undefined
  const current = request.previewHost
  if (current && current.slice(current.indexOf('.') + 1) === domain) return current
  const host = `${previewName()}.${domain}`
  state.update(key, { previewHost: host })
  state.save()
  return host
}

// --- the check ------------------------------------------------------------------------------------

export type DomainVerdict =
  | { kind: 'ok' }
  | { kind: 'no_dns' }
  | { kind: 'not_connected' }
  | { kind: 'other_runner' }
  | { kind: 'other'; detail: string }

/**
 * What the answer for a made-up name under the domain means. With `nonce` this runner's router must answer it; without
 * (doctor, another process) the "no preview here" page of any runner is the good answer.
 */
export function classifyDomainAnswer(a: TunnelAnswer, nonce?: string): DomainVerdict {
  if (a.kind === 'error') {
    return a.code === 'ENOTFOUND' ? { kind: 'no_dns' } : { kind: 'other', detail: a.code ?? a.message }
  }
  const marker = a.headers[ROUTER_HEADER]
  if (nonce === undefined && marker === 'no-preview') return { kind: 'ok' }
  if (nonce !== undefined && a.headers[CHECK_HEADER] === nonce) return { kind: 'ok' }
  if (nonce !== undefined && marker) return { kind: 'other_runner' }
  if (classifyTunnelAnswer(a) === 'not_connected') return { kind: 'not_connected' }
  return { kind: 'other', detail: `HTTP ${a.status}` }
}

export type DomainInfo = { domain: string; tunnelId: string }

export function describeDomainProblem(v: Exclude<DomainVerdict, { kind: 'ok' }>, info: DomainInfo, logFile: string): string {
  const { domain, tunnelId } = info
  const record = `a proxied CNAME record with name * in the zone of ${domain}, pointing to ${tunnelId}.cfargotunnel.com`
  switch (v.kind) {
    case 'no_dns':
      return `*.${domain} does not resolve. Add ${record}.`
    case 'not_connected':
      return `The tunnel is not connected: Cloudflare has nothing to send *.${domain} to. See ${logFile}.`
    case 'other_runner':
      return `Another Nooted runner is connected to the same tunnel and answered for ${domain}; visitors would reach the wrong runner. Stop it, or give each runner its own tunnel.`
    case 'other':
      return `Something else answered for an unused name under ${domain} (${v.detail}). Check that *.${domain} is ${record}.`
  }
}

export type CheckOptions = DomainInfo & {
  router: Pick<PreviewRouter, 'registerCheck'>
  log: { info(m: string): void; warn(m: string): void }
  logFile: string
  signal: AbortSignal
  fetch?: typeof fetch
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  attempts?: number
  intervalMs?: number
}

const abortableSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    if (signal.aborted) done()
  })

/** Fetches a one-time name under the domain until this runner answers it, then warns if it never did. Never throws. */
export async function checkPreviewDomain(o: CheckOptions): Promise<void> {
  const { signal } = o
  const host = `${previewName()}.${o.domain}`
  const nonce = randomBytes(16).toString('hex')
  const remove = o.router.registerCheck(host, nonce)
  const attempts = o.attempts ?? 6
  let last: DomainVerdict = { kind: 'ok' }
  let otherRunner = false
  try {
    for (let i = 0; i < attempts && !signal.aborted; i++) {
      if (i > 0) await (o.sleep ?? abortableSleep)(o.intervalMs ?? 5000, signal)
      if (signal.aborted) break
      const answer = await probeUrl(o.fetch ?? fetch, `https://${host}/`, 10_000, signal)
      last = classifyDomainAnswer(answer, nonce)
      if (last.kind === 'ok') break
      if (last.kind === 'other_runner') otherRunner = true
    }
    if (signal.aborted) return
    // With two runners on one tunnel some visits still reach this one, so one foreign answer is worth a warning.
    if (otherRunner) o.log.warn(describeDomainProblem({ kind: 'other_runner' }, o, o.logFile))
    else if (last.kind !== 'ok') o.log.warn(describeDomainProblem(last, o, o.logFile))
    else o.log.info(`Preview domain ${o.domain} reaches this runner`)
  } catch (e) {
    o.log.warn(`Checking the preview domain ${o.domain} failed: ${e instanceof Error ? e.message : String(e)}`)
  } finally {
    remove()
  }
}
