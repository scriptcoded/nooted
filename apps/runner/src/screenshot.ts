import { chromium } from 'playwright-core'
import type { Browser, LaunchOptions, Page, Route } from 'playwright-core'
import type { Logger } from './log.ts'

export const INSTALL_HINT = 'pnpm --filter @nooted/runner exec playwright-core install chromium-headless-shell'

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 }
export const MAX_FULL_PAGE_HEIGHT = 8000

/** The request was not allowed (other origin, bad scheme, credentials, too large, no browser). The message is safe to show the agent. */
export class ScreenshotRefused extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ScreenshotRefused'
  }
}

const OWN_PREVIEW_ONLY = "only the request's own preview can be captured"

function originOf(u: URL): string {
  return `${u.protocol}//${u.host}`
}

function normalizeOrigins(previewOrigins: string[]): string[] {
  const out: string[] = []
  for (const o of previewOrigins) {
    try {
      const u = new URL(o)
      if (u.protocol === 'http:' || u.protocol === 'https:') out.push(originOf(u))
    } catch {
      // ignore unparsable origins
    }
  }
  return out
}

/** True when `url` is http(s), has no credentials and its scheme+host+port is one of `origins`. */
export function isAllowedUrl(url: string, previewOrigins: string[]): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  if (u.username || u.password) return false
  return normalizeOrigins(previewOrigins).includes(originOf(u))
}

/** Resolves the agent's target to an absolute URL on the preview, or throws ScreenshotRefused. */
export function resolveTarget(target: string, previewOrigins: string[]): URL {
  const origins = normalizeOrigins(previewOrigins)
  if (origins.length === 0) throw new ScreenshotRefused('there is no preview to capture yet')
  const t = target.trim()
  if (t === '') throw new ScreenshotRefused('target is empty')
  let u: URL
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(t)) {
    try {
      u = new URL(t)
    } catch {
      throw new ScreenshotRefused('target is not a valid URL')
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ScreenshotRefused('only http and https targets can be captured')
    if (u.username || u.password) throw new ScreenshotRefused('URLs with credentials are not allowed')
    if (!origins.includes(originOf(u))) throw new ScreenshotRefused(OWN_PREVIEW_ONLY)
    return u
  }
  // A path (also "//host/x" and backslash forms must not escape to another host).
  if (t.startsWith('//') || t.startsWith('\\') || t.includes('\\')) throw new ScreenshotRefused(OWN_PREVIEW_ONLY)
  const base = origins[0]!
  u = new URL(t.startsWith('/') ? t : `/${t}`, base)
  if (originOf(u) !== base) throw new ScreenshotRefused(OWN_PREVIEW_ONLY)
  return u
}

export function clampViewport(v?: { width?: number; height?: number }): { width: number; height: number } {
  const clamp = (n: number | undefined, def: number, max: number) =>
    Math.min(max, Math.max(320, Math.round(Number.isFinite(n) ? (n as number) : def)))
  return { width: clamp(v?.width, DEFAULT_VIEWPORT.width, 1920), height: clamp(v?.height, DEFAULT_VIEWPORT.height, 1600) }
}

export type Encoding = { type: 'png' } | { type: 'jpeg'; quality: number }
export const ENCODINGS: Encoding[] = [{ type: 'png' }, { type: 'jpeg', quality: 85 }, { type: 'jpeg', quality: 70 }, { type: 'jpeg', quality: 55 }]

/** Tries PNG, then JPEG at decreasing quality, until the bytes fit. Throws ScreenshotRefused('too large') otherwise. */
export async function encodeWithinLimit(
  encode: (e: Encoding) => Promise<Uint8Array>,
  limit = MAX_IMAGE_BYTES,
): Promise<{ bytes: Uint8Array; encoding: Encoding }> {
  for (const encoding of ENCODINGS) {
    const bytes = await encode(encoding)
    if (bytes.byteLength <= limit) return { bytes, encoding }
  }
  throw new ScreenshotRefused('the screenshot is too large even as a compressed JPEG; use a smaller viewport, a selector or skip fullPage')
}

// ---- browser manager (modelled on the server's render/browser.ts) ----

export type BrowserManagerOptions = {
  chromiumPath?: string
  /** Close the browser after this long without use. Default 5 minutes. */
  idleMs?: number
  /** After a failed launch, report unavailable for this long. Default 10 minutes. */
  unavailableMs?: number
  /** Maximum concurrent captures. Default 2. */
  maxConcurrent?: number
  now?: () => number
  launch?: (options: LaunchOptions) => Promise<Browser>
  log?: (line: string) => void
}

export type BrowserManager = {
  withBrowser<T>(fn: (browser: Browser) => Promise<T>): Promise<T>
  isAvailable(): boolean
  close(): Promise<void>
}

export function createBrowserManager(options: BrowserManagerOptions = {}): BrowserManager {
  const idleMs = options.idleMs ?? 5 * 60_000
  const unavailableMs = options.unavailableMs ?? 10 * 60_000
  const maxConcurrent = options.maxConcurrent ?? 2
  const now = options.now ?? Date.now
  const launch = options.launch ?? ((o) => chromium.launch(o))
  const log = options.log ?? ((line) => console.warn(line))

  let browser: Browser | undefined
  let launching: Promise<Browser> | undefined
  let unavailableUntil = 0
  let loggedUnavailable = false
  let active = 0
  let idleTimer: ReturnType<typeof setTimeout> | undefined
  const waiting: Array<() => void> = []

  const isAvailable = () => now() >= unavailableUntil

  async function getBrowser(): Promise<Browser> {
    if (browser) return browser
    if (!isAvailable()) throw new ScreenshotRefused(`screenshots are unavailable: the browser failed to launch recently (install with \`${INSTALL_HINT}\`)`)
    launching ??= (async () => {
      try {
        const launched = await launch({
          headless: true,
          handleSIGINT: false,
          handleSIGTERM: false,
          handleSIGHUP: false,
          ...(options.chromiumPath ? { executablePath: options.chromiumPath } : {}),
        })
        launched.on('disconnected', () => {
          if (browser === launched) browser = undefined
        })
        browser = launched
        loggedUnavailable = false
        return launched
      } catch (error) {
        unavailableUntil = now() + unavailableMs
        if (!loggedUnavailable) {
          loggedUnavailable = true
          const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
          log(`Screenshots are unavailable: could not launch Chromium (${reason}). Install a browser with \`${INSTALL_HINT}\`.`)
        }
        throw new ScreenshotRefused(`screenshots are unavailable: no browser could be launched (install with \`${INSTALL_HINT}\`)`, { cause: error })
      } finally {
        launching = undefined
      }
    })()
    return launching
  }

  async function acquire(): Promise<void> {
    if (active < maxConcurrent) {
      active++
      return
    }
    await new Promise<void>((resolve) => waiting.push(resolve))
  }

  function release(): void {
    const next = waiting.shift()
    if (next) return next()
    active--
    if (active === 0) {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => void close(), idleMs)
      idleTimer.unref()
    }
  }

  async function close(): Promise<void> {
    clearTimeout(idleTimer)
    const current = browser
    browser = undefined
    await current?.close().catch(() => {})
  }

  return {
    isAvailable,
    close,
    async withBrowser(fn) {
      await acquire()
      clearTimeout(idleTimer)
      try {
        return await fn(await getBrowser())
      } finally {
        release()
      }
    },
  }
}

// ---- the service ----

export type CaptureArgs = {
  itemId: string
  target: string
  selector?: string
  viewport?: { width?: number; height?: number }
  fullPage?: boolean
  previewOrigins: string[]
  /** Upload through this request's own Nooted connection (its origin's client). Defaults to the service's `upload`. */
  upload?: (itemId: string, bytes: Uint8Array) => Promise<string>
}

/** What a capture really shows. `warnings` are written by the runner from fixed templates; `title` is sanitized page text. */
export type CaptureResult = {
  /** The uploaded attachment id. */
  id: string
  /** Path and query that were asked for. */
  requested: string
  /** page.url() after load and redirects. */
  finalUrl: string
  /** Main response status, when known. */
  status: number | null
  /** Page title: control characters, quotes, backticks and brackets removed, whitespace collapsed, at most 80 characters. */
  title: string
  warnings: string[]
}

export type ScreenshotService = {
  /** Captures and uploads. Throws ScreenshotRefused for anything not allowed. */
  capture(args: CaptureArgs): Promise<CaptureResult>
}

const MAX_TITLE = 80
const SIGNIN_PATH = /(^|\/)(log-?in|sign-?in|auth|sso)(\/|$)/i

/** Untrusted page text made safe for a one-line, quoted caption. */
export function sanitizeTitle(raw: string): string {
  const t = raw
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/["`[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return t.length > MAX_TITLE ? `${t.slice(0, MAX_TITLE - 1)}…` : t
}

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') || '/' : p)

/** Warnings composed only from fixed templates (and URL paths), never from page text. */
export function composeWarnings(o: { requestedPath: string; finalPath: string; status: number | null; passwordField: boolean }): string[] {
  const out: string[] = []
  if (trimSlash(o.requestedPath) !== trimSlash(o.finalPath)) out.push(`asked for ${o.requestedPath} but the page ended on ${o.finalPath}`)
  if (SIGNIN_PATH.test(o.finalPath) || o.passwordField) out.push('looks like a sign-in page')
  if (o.status !== null && o.status >= 400) out.push(`the page answered HTTP ${o.status}`)
  return out
}

export type ScreenshotServiceOptions = {
  browser: Pick<BrowserManager, 'withBrowser' | 'isAvailable'>
  upload?(itemId: string, bytes: Uint8Array): Promise<string>
  log?: Pick<Logger, 'info' | 'warn'>
  /** Settle time after load. Default 300 ms. */
  settleMs?: number
  navigationTimeoutMs?: number
}

export function createScreenshotService(opts: ScreenshotServiceOptions): ScreenshotService {
  const settleMs = opts.settleMs ?? 300
  const timeout = opts.navigationTimeoutMs ?? 30_000

  async function shoot(page: Page, a: CaptureArgs, viewport: { width: number; height: number }): Promise<Uint8Array> {
    const encode = async (e: Encoding): Promise<Uint8Array> => {
      const common = e.type === 'jpeg' ? ({ type: 'jpeg', quality: e.quality } as const) : ({ type: 'png' } as const)
      if (a.selector) {
        const loc = page.locator(a.selector).first()
        try {
          return await loc.screenshot({ ...common, timeout: 10_000 })
        } catch (err) {
          throw new ScreenshotRefused(`could not capture selector ${JSON.stringify(a.selector)}: ${(err as Error).message.split('\n')[0]}`)
        }
      }
      if (a.fullPage) {
        const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight ?? 0))
        const clipHeight = Math.max(1, Math.min(MAX_FULL_PAGE_HEIGHT, height))
        return await page.screenshot({ ...common, fullPage: true, clip: { x: 0, y: 0, width: viewport.width, height: clipHeight } })
      }
      return await page.screenshot(common)
    }
    const { bytes, encoding } = await encodeWithinLimit(encode)
    if (encoding.type !== 'png') opts.log?.info(`screenshot re-encoded as JPEG q${encoding.quality} (${bytes.byteLength} bytes)`)
    return bytes
  }

  return {
    async capture(a) {
      const url = resolveTarget(a.target, a.previewOrigins)
      const viewport = clampViewport(a.viewport)
      const meta = { status: null as number | null, finalUrl: '', title: '', passwordField: false }
      const bytes = await opts.browser.withBrowser(async (browser) => {
        const context = await browser.newContext({ viewport, acceptDownloads: false, serviceWorkers: 'block' })
        let refused = false
        try {
          const page = await context.newPage()
          // Only top-level navigations (including redirects) must stay on the allowed origins; subresources may go anywhere.
          await page.route('**/*', async (route: Route) => {
            const req = route.request()
            if (req.isNavigationRequest() && req.frame() === page.mainFrame() && !isAllowedUrl(req.url(), a.previewOrigins)) {
              refused = true
              await route.abort('blockedbyclient')
              return
            }
            await route.continue()
          })
          try {
            const response = await page.goto(url.toString(), { waitUntil: 'load', timeout })
            meta.status = typeof response?.status === 'function' ? response.status() : null
          } catch (err) {
            if (refused) throw new ScreenshotRefused(`${OWN_PREVIEW_ONLY} (the page tried to navigate elsewhere)`)
            throw new ScreenshotRefused(`could not load ${url.pathname}: ${(err as Error).message.split('\n')[0]}`)
          }
          if (refused || !isAllowedUrl(page.url(), a.previewOrigins)) {
            throw new ScreenshotRefused(`${OWN_PREVIEW_ONLY} (the page navigated elsewhere)`)
          }
          if (settleMs > 0) await page.waitForTimeout(settleMs)
          meta.finalUrl = page.url().replace(/\[/g, '%5B').replace(/\]/g, '%5D')
          meta.title = sanitizeTitle(await page.title().catch(() => ''))
          meta.passwordField = (await page.locator('input[type="password"]').count().catch(() => 0)) > 0
          return await shoot(page, a, viewport)
        } finally {
          await context.close().catch(() => {})
        }
      })
      const upload = a.upload ?? opts.upload
      if (!upload) throw new Error('No upload function for this screenshot')
      const id = await upload(a.itemId, bytes)
      opts.log?.info(`screenshot uploaded for ${a.itemId} (${bytes.byteLength} bytes)`)
      let finalPath = url.pathname
      try {
        finalPath = new URL(meta.finalUrl).pathname
      } catch {
        // keep the requested path
      }
      const requested = `${url.pathname}${url.search}`
      const warnings = composeWarnings({ requestedPath: url.pathname, finalPath, status: meta.status, passwordField: meta.passwordField })
      return { id, requested, finalUrl: meta.finalUrl, status: meta.status, title: meta.title, warnings }
    },
  }
}
