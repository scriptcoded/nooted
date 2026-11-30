import { createHash } from 'node:crypto'

/**
 * Canonical form of a Nooted origin: `scheme://host[:port]`, lowercase host, default ports dropped,
 * no path, query or trailing slash. Trust decisions compare these strings exactly (scheme, host and port).
 * Throws on anything that is not an http(s) URL without credentials.
 */
export function normalizeOrigin(input: string): string {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new Error(`Not a valid URL: ${input}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`Nooted origin must be http or https: ${input}`)
  if (url.username || url.password) throw new Error(`Nooted origin must not contain credentials: ${input}`)
  return url.origin // URL already lowercases the host and drops default ports
}

/** True when two URLs have the same canonical origin. Invalid URLs never match. */
export function sameOrigin(a: string, b: string): boolean {
  try {
    return normalizeOrigin(a) === normalizeOrigin(b)
  } catch {
    return false
  }
}

/**
 * A filesystem-safe, human-recognisable and collision-free name for an origin, used for per-origin files
 * and log directories: `<host>[_port]-<scheme>-<8 hex of sha256(origin)>`.
 */
export function originSlug(origin: string): string {
  const n = normalizeOrigin(origin)
  const url = new URL(n)
  const host = url.hostname.replace(/[^a-z0-9.-]/g, '_')
  const port = url.port ? `_${url.port}` : ''
  const hash = createHash('sha256').update(n).digest('hex').slice(0, 8)
  return `${host}${port}-${url.protocol.slice(0, -1)}-${hash}`
}
