// Opening, closing and hiding the bar's drawer. Every trigger (shake, shortcut, the bar, nooted.open()) goes through here.
import { hydratePreview } from './auth/preview.ts'
import { currentToken } from './auth/sign-in.ts'
import { isTokenValid } from './auth/token.ts'
import { cancelCapture } from './capture/controller.ts'
import { getState, setState, type ReportDraft } from './state.ts'

const HIDDEN_KEY = 'nooted:hidden'

const newDraft = (): ReportDraft => ({ note: '', captures: [], lastN: 0, openedAt: Date.now(), url: location.href })

function hasStorage(): boolean {
  try {
    return !!window.sessionStorage
  } catch {
    return false
  }
}

/** Reads the token stored for this tab again: it may have run out, or the app may have cleared it at logout. */
export function refreshToken(): void {
  const { token, previewMode } = getState()
  // After a network error the preview token was kept; ask again now that the person wants to report.
  if (previewMode) {
    if (!isTokenValid(token, Date.now())) void hydratePreview()
  } else if (hasStorage() || !isTokenValid(token, Date.now())) {
    setState({ token: currentToken() })
  }
}

/** Starts a new report unless one is being written. The page and time are those of the start. Returns whether it did. */
export function ensureDraft(): boolean {
  const { draft, note, phase } = getState()
  if (phase !== 'write' && phase !== 'sent') return false
  if (draft && (note.trim() !== '' || draft.captures.length > 0)) return false
  setState({ draft: newDraft(), note: '', phase: 'write', editorCaret: undefined, captureNotice: undefined })
  return true
}

/**
 * Opens the drawer, with the draft if there is one. Ignored (returns false) when it is already showing or a
 * capture is being taken.
 */
export function trigger(): boolean {
  const { open, hidden, captureMode } = getState()
  if (captureMode || (open && !hidden)) return false
  refreshToken()
  const fresh = ensureDraft()
  setState({ open: true })
  setHidden(false)
  if (fresh) {
    // Observable by tests and by the host page.
    document.documentElement.dataset.nootedOpened = String(Number(document.documentElement.dataset.nootedOpened ?? 0) + 1)
    window.dispatchEvent(new CustomEvent('nooted:open'))
  }
  return true
}

/** "Sent" has been seen once the drawer closes. */
const seen = () => (getState().phase === 'sent' ? ({ phase: 'write' } as const) : {})

/** Closes the drawer; the bar stays and the draft is kept. */
export function minimise(): void {
  setState({ open: false, editing: false, ...seen() })
}

/** Hides the bar (or the open drawer) behind the tab, or brings back what was hidden. Remembered on this device. */
export function setHidden(hidden: boolean): void {
  if (getState().hidden === hidden) return
  setState({ hidden, ...(hidden ? seen() : {}) })
  try {
    if (hidden) localStorage.setItem(HIDDEN_KEY, '1')
    else localStorage.removeItem(HIDDEN_KEY)
  } catch {
    // Not remembered.
  }
}

export function loadHidden(): void {
  try {
    if (localStorage.getItem(HIDDEN_KEY) === '1') setState({ hidden: true })
  } catch {
    // Shown.
  }
}

/** Closes everything and discards the draft (Nooted is turned off). */
export function close(): void {
  cancelCapture()
  setState({ open: false, phase: 'write', draft: undefined, saved: undefined, note: '', captureNotice: undefined, editorCaret: undefined, editing: false })
}
