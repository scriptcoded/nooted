import { createFileAuthProvider, authFileFor, NeedsLoginError } from './auth.ts'
import type { FileAuthProvider } from './auth.ts'
import { createNootedClient } from './nooted-client.ts'
import type { NootedClient, NootedClientOptions } from './nooted-client.ts'
import { normalizeOrigin } from './origin.ts'

/** `untrusted`: tracked requests can outlive their origin's entry in the config; nothing may be sent there. */
export type OriginStatus = { state: 'ok' | 'needs_login' | 'untrusted'; detail?: string }

export type ClientRegistryOptions = {
  authDir: string
  /** Already normalized (see origin.ts). */
  trustedOrigins: string[]
  createProvider?: (o: { authFile: string; origin: string }) => FileAuthProvider
  createClient?: (o: Pick<NootedClientOptions, 'url' | 'provider'>) => NootedClient
  log: (message: string) => void
  now?: () => number
  /** Called on every transition: needs_login set (or its detail changed) and cleared. */
  onOriginStatus?: (origin: string, status: OriginStatus) => void
}

export type ClientRegistry = {
  /** The (lazily created, cached) client of a trusted origin. Throws for an origin that is not trusted. */
  clientFor(origin: string): NootedClient
  status(origin: string): OriginStatus
  /** Status of every origin that has a client or a recorded state. */
  statuses(): Record<string, OriginStatus>
  markNeedsLogin(origin: string, err?: unknown): void
  clearNeedsLogin(origin: string): void
  /** Runs fn with the origin's client: NeedsLoginError marks needs_login (and is rethrown), success clears it. */
  guard<T>(origin: string, fn: (client: NootedClient) => Promise<T>): Promise<T>
  /** Trusted origins. */
  origins(): string[]
  close(): Promise<void>
}

export function createClientRegistry(opts: ClientRegistryOptions): ClientRegistry {
  const trusted = opts.trustedOrigins.map((o) => normalizeOrigin(o))
  const now = opts.now
  const entries = new Map<string, { provider: FileAuthProvider; client: NootedClient }>()
  const needs = new Map<string, string>()

  const trustedOrigin = (origin: string): string => {
    let n: string
    try {
      n = normalizeOrigin(origin)
    } catch (e) {
      throw new Error(`Invalid Nooted origin: ${e instanceof Error ? e.message : String(e)}`)
    }
    if (!trusted.includes(n)) {
      throw new Error(`Nooted origin ${n} is not trusted: add it to \`origins\` in the runner config.`)
    }
    return n
  }

  const createProvider =
    opts.createProvider ??
    ((o) => createFileAuthProvider({ authFile: o.authFile, origin: o.origin, redirectUrl: 'http://127.0.0.1/callback', ...(now ? { now } : {}) }))
  const createClient = opts.createClient ?? ((o) => createNootedClient({ ...o, ...(now ? { now } : {}) }))

  const reg: ClientRegistry = {
    clientFor(origin) {
      const n = trustedOrigin(origin)
      let e = entries.get(n)
      if (!e) {
        const provider = createProvider({ authFile: authFileFor(opts.authDir, n), origin: n })
        e = { provider, client: createClient({ url: n, provider }) }
        entries.set(n, e)
      }
      return e.client
    },
    status(origin) {
      const n = normalizeOrigin(origin)
      if (!trusted.includes(n)) return { state: 'untrusted' }
      const detail = needs.get(n)
      return detail === undefined ? { state: 'ok' } : { state: 'needs_login', ...(detail ? { detail } : {}) }
    },
    statuses() {
      const out: Record<string, OriginStatus> = {}
      for (const o of [...entries.keys(), ...needs.keys()]) out[o] = reg.status(o)
      return out
    },
    markNeedsLogin(origin, err) {
      const n = normalizeOrigin(origin)
      const detail = err instanceof Error ? err.message : err === undefined ? '' : String(err)
      const had = needs.get(n)
      if (had === undefined) opts.log(`Not signed in to ${n}: run \`nooted-runner login ${n}\`. Other origins keep working.`)
      needs.set(n, detail)
      if (had !== detail) opts.onOriginStatus?.(n, reg.status(n))
    },
    clearNeedsLogin(origin) {
      const n = normalizeOrigin(origin)
      if (needs.delete(n)) {
        opts.log(`Signed in to ${n} again.`)
        opts.onOriginStatus?.(n, { state: 'ok' })
      }
    },
    async guard(origin, fn) {
      const client = reg.clientFor(origin)
      try {
        const result = await fn(client)
        reg.clearNeedsLogin(origin)
        return result
      } catch (err) {
        if (err instanceof NeedsLoginError) reg.markNeedsLogin(origin, err)
        throw err
      }
    },
    origins: () => [...trusted],
    async close() {
      const all = [...entries.values()]
      entries.clear()
      await Promise.all(all.map((e) => e.client.close().catch(() => {})))
    },
  }
  return reg
}

/**
 * A client of one origin whose every call goes through `registry.guard`: a NeedsLoginError marks only that origin
 * `needs_login` (and is still thrown to the caller), a success clears it. Safe to hand out and keep.
 */
export function guardedClient(registry: Pick<ClientRegistry, 'guard' | 'clientFor'>, origin: string): NootedClient {
  registry.clientFor(origin) // fails fast for an untrusted origin
  return new Proxy({} as NootedClient, {
    get(_t, prop: string | symbol) {
      if (typeof prop !== 'string') return undefined
      return (...args: unknown[]) =>
        registry.guard(origin, (c) => (c as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[prop]!(...args))
    },
  })
}
