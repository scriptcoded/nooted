import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname } from 'node:path'
import { auth } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { normalizeOrigin, originSlug } from './origin.ts'
import type { Spawner } from './spawn.ts'

/** Exactly what the runner asks for (Nooted's default grant omits feedback.collaborate). */
export const RUNNER_SCOPE = 'feedback.read feedback.write feedback.collaborate'

/** Credentials are gone or can no longer be refreshed: the person must run `nooted-runner login`. */
export class NeedsLoginError extends Error {
  constructor(detail?: string) {
    super(`Not signed in to Nooted${detail ? ` (${detail})` : ''}. Run \`nooted-runner login\` again.`)
    this.name = 'NeedsLoginError'
  }
}

type AuthFile = {
  /** Normalized origin these credentials belong to (absent in files written before per-origin storage). */
  origin?: string
  clientInformation?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  /** Epoch ms at which the access token expires (from expires_in when saved). */
  expiresAt?: number
  codeVerifier?: string
}

export type FileAuthProvider = OAuthClientProvider & {
  /** Epoch ms the stored access token expires, or null when unknown / no tokens. */
  accessTokenExpiresAt(): number | null
  hasTokens(): boolean
}

export type FileAuthProviderOptions = {
  authFile: string
  /** Normalized origin the file belongs to: stamped on every write; a file stamped for another origin reads as empty. */
  origin?: string
  redirectUrl: string
  scope?: string
  clientName?: string
  /**
   * Called when the SDK needs the person to authorize (login only). Without it the provider
   * is headless: any need to authorize throws NeedsLoginError.
   */
  onRedirect?: (authorizationUrl: URL) => void | Promise<void>
  now?: () => number
}

function readAuthFile(file: string, origin?: string): AuthFile {
  if (!existsSync(file)) return {}
  try {
    const json: unknown = JSON.parse(readFileSync(file, 'utf8'))
    if (!json || typeof json !== 'object' || Array.isArray(json)) return {}
    const data = json as AuthFile
    // Credentials of another origin must never be sent here.
    if (origin && data.origin !== undefined && data.origin !== origin) return {}
    return data
  } catch {
    // A corrupt file is the same as no credentials.
    return {}
  }
}

function writeAuthFile(file: string, data: AuthFile, origin?: string): void {
  const dir = dirname(file)
  mkdirSync(dir, { recursive: true, ...(origin ? { mode: 0o700 } : {}) })
  if (origin) chmodSync(dir, 0o700)
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify(origin ? { ...data, origin } : data, null, 2) + '\n', { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

/** `<authDir>/<originSlug(origin)>.json` */
export function authFileFor(authDir: string, origin: string): string {
  return join(authDir, `${originSlug(origin)}.json`)
}

export type AdoptLegacyOptions = {
  /** The old single auth file (`<configDir>/auth.json`). */
  legacyFile: string
  authDir: string
  /** The origin the legacy file was for (the old config's `url`), or undefined when ambiguous/absent. */
  legacyOrigin: string | undefined
  /** Already normalized. */
  trustedOrigins: string[]
  log: (message: string) => void
}

/**
 * Moves the legacy single auth file to its per-origin location when its origin is trusted and no per-origin file
 * exists yet. Otherwise leaves it untouched (and says so). Idempotent. Returns whether a file was moved.
 */
export function adoptLegacyAuth(opts: AdoptLegacyOptions): boolean {
  const { legacyFile, authDir, legacyOrigin, trustedOrigins, log } = opts
  if (!existsSync(legacyFile)) return false
  let origin: string | undefined
  try {
    origin = legacyOrigin === undefined ? undefined : normalizeOrigin(legacyOrigin)
  } catch {
    origin = undefined
  }
  if (!origin || !trustedOrigins.includes(origin)) {
    log(
      `Found ${legacyFile} from an older runner version, but ${origin ?? 'its Nooted origin'} is not a trusted origin, so it was left untouched. ` +
        'List the origin in `origins` in the runner config to have it adopted, or run `nooted-runner login <origin>`.',
    )
    return false
  }
  const target = authFileFor(authDir, origin)
  if (existsSync(target)) return false
  mkdirSync(authDir, { recursive: true, mode: 0o700 })
  chmodSync(authDir, 0o700)
  renameSync(legacyFile, target)
  chmodSync(target, 0o600)
  const data = readAuthFile(target)
  writeAuthFile(target, data, origin)
  log(`Moved the existing sign-in to ${target} (for ${origin}).`)
  return true
}

/**
 * The secrets (access and refresh tokens) of EVERY origin's auth file in `authDir`, for redaction. Reads the
 * directory on each call (tokens rotate, origins come and go); a file is only re-parsed when its mtime or size changed.
 * `extraFiles` (e.g. a not yet adopted legacy auth.json) are included too. Never throws.
 */
export function authSecrets(authDir: string, extraFiles: string[] = []): () => string[] {
  const cache = new Map<string, { sig: string; secrets: string[] }>()
  return () => {
    let files: string[] = []
    try {
      files = readdirSync(authDir).filter((n) => n.endsWith('.json')).map((n) => join(authDir, n))
    } catch {
      // no auth dir yet
    }
    const out: string[] = []
    for (const file of [...files, ...extraFiles]) {
      try {
        const st = statSync(file)
        const sig = `${st.mtimeMs}:${st.size}`
        let hit = cache.get(file)
        if (!hit || hit.sig !== sig) {
          const json = JSON.parse(readFileSync(file, 'utf8')) as AuthFile
          const secrets = [json.tokens?.access_token, json.tokens?.refresh_token, json.clientInformation && 'client_secret' in json.clientInformation ? json.clientInformation.client_secret : undefined]
          hit = { sig, secrets: secrets.filter((x): x is string => typeof x === 'string' && x.length > 0) }
          cache.set(file, hit)
        }
        out.push(...hit.secrets)
      } catch {
        cache.delete(file)
      }
    }
    return out
  }
}

export function createFileAuthProvider(opts: FileAuthProviderOptions): FileAuthProvider {
  const { authFile } = opts
  const scope = opts.scope ?? RUNNER_SCOPE
  const now = opts.now ?? Date.now
  const { origin } = opts
  const read = () => readAuthFile(authFile, origin)
  const update = (patch: (f: AuthFile) => AuthFile) => writeAuthFile(authFile, patch(read()), origin)
  return {
    get redirectUrl() {
      return opts.redirectUrl
    },
    get clientMetadata(): OAuthClientMetadata {
      return {
        client_name: opts.clientName ?? 'Nooted runner',
        redirect_uris: [opts.redirectUrl],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
        scope,
      }
    },
    state: () => randomBytes(16).toString('base64url'),
    clientInformation: () => read().clientInformation,
    saveClientInformation: (clientInformation) => update((f) => ({ ...f, clientInformation })),
    tokens: () => read().tokens,
    saveTokens: (tokens) =>
      update((f) => {
        const { expiresAt: _drop, ...rest } = f
        return {
          ...rest,
          tokens,
          ...(typeof tokens.expires_in === 'number' ? { expiresAt: now() + tokens.expires_in * 1000 } : {}),
        }
      }),
    saveCodeVerifier: (codeVerifier) => update((f) => ({ ...f, codeVerifier })),
    codeVerifier() {
      const v = read().codeVerifier
      if (!v) throw new Error('No PKCE code verifier saved; start the login again')
      return v
    },
    redirectToAuthorization(url) {
      if (!opts.onRedirect) throw new NeedsLoginError()
      return opts.onRedirect(url)
    },
    invalidateCredentials(what) {
      update((f) => {
        const next = { ...f }
        if (what === 'all' || what === 'client') delete next.clientInformation
        if (what === 'all' || what === 'tokens') {
          delete next.tokens
          delete next.expiresAt
        }
        if (what === 'all' || what === 'verifier') delete next.codeVerifier
        return next
      })
    },
    accessTokenExpiresAt: () => read().expiresAt ?? null,
    hasTokens: () => Boolean(read().tokens?.access_token),
  }
}

/** Best-effort browser launch; resolves true if something was started. Never throws. */
export type OpenBrowser = (url: string) => Promise<boolean>

export type LoginOptions = {
  /** Nooted MCP endpoint (https://nooted.example/mcp) or the origin (then `/mcp` is appended). */
  url: string
  authFile: string
  log: (message: string) => void
  /** Test seam: the runner never opens a browser itself; it prints the URL for the person to open. */
  openBrowser?: OpenBrowser
  /**
   * Lets the person paste the redirect URL instead, for when their browser cannot reach the loopback listener
   * (WSL, another machine). Resolves with the pasted text; aborted when login ends.
   */
  readRedirect?: (signal: AbortSignal) => Promise<string>
  scope?: string
  /** How long to wait for the person to approve. Default 5 minutes. */
  timeoutMs?: number
  fetchFn?: FetchLike
}

const PAGE = (title: string, message: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem}</style></head><body><h1>${title}</h1><p>${message}</p></body></html>`

/** Interactive OAuth sign-in: DCR, PKCE S256, loopback redirect. Stores client info and tokens in authFile. */
export async function login(opts: LoginOptions): Promise<void> {
  const scope = opts.scope ?? RUNNER_SCOPE
  // Start from scratch: the registered redirect URI contains this run's ephemeral port.
  const origin = normalizeOrigin(opts.url)
  writeAuthFile(opts.authFile, {}, origin)

  const expectedState = { value: '' }
  let resolveCode!: (c: { code: string }) => void
  let rejectCode!: (e: Error) => void
  const codePromise = new Promise<{ code: string }>((res, rej) => {
    resolveCode = res
    rejectCode = rej
  })
  codePromise.catch(() => {})

  /** Handles the redirect parameters from either the loopback request or a pasted URL. */
  const handleRedirect = (params: URLSearchParams): { status: number; title: string; msg: string } => {
    if (params.get('state') !== expectedState.value) {
      return { status: 400, title: 'Sign-in failed', msg: 'The state did not match. Start `nooted-runner login` again.' }
    }
    const error = params.get('error')
    if (error) {
      rejectCode(new Error(`Authorization failed: ${error}${params.get('error_description') ? ` (${params.get('error_description')})` : ''}`))
      return { status: 400, title: 'Sign-in failed', msg: 'Nooted did not authorize the runner. You can close this tab.' }
    }
    const code = params.get('code')
    if (!code) return { status: 400, title: 'Sign-in failed', msg: 'No authorization code was returned.' }
    resolveCode({ code })
    return { status: 200, title: 'Signed in', msg: 'The runner is signed in to Nooted. You can close this tab.' }
  }

  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (u.pathname !== '/callback') {
      res.writeHead(404).end()
      return
    }
    const r = handleRedirect(u.searchParams)
    res.writeHead(r.status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(PAGE(r.title, r.msg))
  })
  await new Promise<void>((res, rej) => {
    server.once('error', rej)
    server.listen(0, '127.0.0.1', res)
  })
  const redirectUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`
  let timer: NodeJS.Timeout | undefined
  const pasteAbort = new AbortController()
  try {
    const provider = createFileAuthProvider({
      authFile: opts.authFile,
      origin,
      redirectUrl,
      scope,
      onRedirect: async (authorizationUrl) => {
        expectedState.value = authorizationUrl.searchParams.get('state') ?? ''
        opts.log(`Open this URL in your browser to sign in to Nooted:\n${authorizationUrl.toString()}`)
        if (opts.readRedirect) {
          opts.log(
            `After you approve, the browser is sent to ${redirectUrl}. If that page does not load (for example under WSL, or when the browser is on another machine), copy the full address from the browser's address bar, paste it here and press Enter:`,
          )
        }
        if (opts.openBrowser) await opts.openBrowser(authorizationUrl.toString()).catch(() => false)
      },
    })
    const serverUrl = new URL(opts.url)
    if (!serverUrl.pathname.replace(/\/+$/, '').endsWith('/mcp')) serverUrl.pathname = `${serverUrl.pathname.replace(/\/+$/, '')}/mcp`
    const base = { serverUrl, scope, ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}) }
    const first = await auth(provider, base)
    if (first !== 'REDIRECT') throw new Error('Unexpected sign-in state: already authorized')
    if (opts.readRedirect) {
      void (async () => {
        try {
          for (;;) {
            const text = (await opts.readRedirect!(pasteAbort.signal)).trim()
            if (!text) continue
            let u: URL
            try {
              u = new URL(text)
            } catch {
              opts.log('That is not a URL. Paste the full address from the browser, starting with http://127.0.0.1')
              continue
            }
            if (u.pathname !== '/callback') {
              opts.log('That URL is not the sign-in redirect (its path should be /callback). Paste the full address from the address bar.')
              continue
            }
            const r = handleRedirect(u.searchParams)
            if (r.status === 200) return
            opts.log(`${r.title}: ${r.msg}`)
            if (u.searchParams.get('error')) return
          }
        } catch {
          // aborted (login ended) or input closed
        }
      })()
    }
    const timeoutMs = opts.timeoutMs ?? 5 * 60_000
    const timeout = new Promise<never>((_, rej) => {
      timer = setTimeout(() => rej(new Error('Timed out waiting for the browser sign-in')), timeoutMs)
    })
    const { code } = await Promise.race([codePromise, timeout])
    const second = await auth(provider, { ...base, authorizationCode: code })
    if (second !== 'AUTHORIZED') throw new Error('Sign-in did not complete')
    opts.log('Signed in.')
  } finally {
    clearTimeout(timer)
    pasteAbort.abort()
    server.close()
    server.closeAllConnections()
  }
}
