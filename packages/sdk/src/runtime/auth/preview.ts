// Preview mode: the page was opened from a request in Nooted with a preview token (`#nooted=<token>`).
// The loader keeps the token in this tab's sessionStorage; the runtime exchanges it for the usual stored token.
import { log } from '../safe.ts'
import { getState, setState } from '../state.ts'
import { nootedUrl, projectKey } from './sign-in.ts'
import { clearToken, saveToken } from './token.ts'

export const PREVIEW_KEY = 'nooted:preview'

export const PREVIEW_EXPIRED_TEXT = 'This preview link has expired. Open the preview again from Nooted.'
export const PREVIEW_INFO_TEXT = 'This report is added to the request you are reviewing in Nooted.'

/** The token while storage is unavailable. */
let held: string | null = null

/** Moves a `nooted=<token>` fragment parameter out of the address (same rules as the loader) and returns the token. */
export function consumeFragmentToken(): string | null {
  const hash = location.hash
  const match = /[#&]nooted=([\w-]+)/.exec(hash)
  if (!match) return null
  const rest = hash
    .slice(1)
    .split('&')
    .filter((part) => !/^nooted=/.test(part))
    .join('&')
  try {
    history.replaceState(history.state, '', location.pathname + location.search + (rest ? `#${rest}` : ''))
  } catch {
    // Leave the address as it is.
  }
  return match[1]!
}

/** The preview token for this tab (from sessionStorage, else from the fragment), or null for an ordinary page. */
export function takePreviewToken(): string | null {
  let token: string | null = held
  try {
    token = sessionStorage.getItem(PREVIEW_KEY) || token
  } catch {
    // Storage unavailable.
  }
  if (!token) {
    token = consumeFragmentToken()
    if (token) {
      try {
        sessionStorage.setItem(PREVIEW_KEY, token)
      } catch {
        // Kept in memory below.
      }
    }
  }
  held = token
  return token
}

function forget(): void {
  held = null
  try {
    sessionStorage.removeItem(PREVIEW_KEY)
  } catch {
    // Nothing to clear.
  }
  clearToken(projectKey())
}

/** The token ended (401/403): forget it and let the report window say so. No-op outside preview mode. */
export function expirePreview(): void {
  if (!getState().previewMode) return
  forget()
  setState({ token: null, previewExpired: true })
}

/** Preview mode ends without an expiry message (sign-out). */
export function leavePreview(): void {
  forget()
  setState({ previewMode: false, previewExpired: false })
}

let inflight: Promise<void> | undefined

/**
 * Asks Nooted for the preview token's details and stores the answer as the usual token. A network error
 * or server error keeps the token for a later try; 401 and 403 end the preview.
 */
export function hydratePreview(): Promise<void> {
  const token = held
  if (!token) return Promise.resolve()
  inflight ??= (async () => {
    try {
      const response = await fetch(`${nootedUrl()}/api/sdk/token`, { headers: { authorization: `Bearer ${token}` } })
      if (response.status === 401 || response.status === 403) return expirePreview()
      if (response.status !== 200) return
      const body = (await response.json()) as { expiresAt?: unknown; user?: { name?: unknown; email?: unknown } }
      if (typeof body.expiresAt !== 'number') return
      const stored = {
        token,
        expiresAt: body.expiresAt,
        user: { name: String(body.user?.name ?? ''), email: String(body.user?.email ?? '') },
      }
      if (held !== token) return
      saveToken(projectKey(), stored)
      setState({ token: stored, previewExpired: false })
    } catch (error) {
      log.warn('could not reach Nooted for the preview token', error)
    } finally {
      inflight = undefined
    }
  })()
  return inflight
}

/** Starts preview mode when this tab holds a preview token. Returns whether it did. */
export function startPreview(): boolean {
  if (!takePreviewToken()) return false
  setState({ previewMode: true })
  void hydratePreview()
  return true
}
