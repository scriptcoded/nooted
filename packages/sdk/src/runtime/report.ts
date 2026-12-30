// What the buttons in the bar and drawer do. Lives outside the UI, so sending and signing in go on while the
// drawer is closed or the bar is hidden.
import { unknownTokens } from '@nooted/shared/note'
import { expirePreview, hydratePreview } from './auth/preview.ts'
import { projectKey, startSignIn, type SignInSession } from './auth/sign-in.ts'
import { clearToken, isTokenValid } from './auth/token.ts'
import { log } from './safe.ts'
import { getState, setState, subscribe, type ReportDraft } from './state.ts'
import { ensureDraft, refreshToken, trigger } from './trigger.ts'
import { pass, refreshPending, setOnSettled } from './upload/retry.ts'
import { reportId, sendReport, unqueue, type SendOutcome } from './upload/send.ts'
import type { LookAction } from './ui/look.ts'

/** How long the closed bar says "Sent". */
const SENT_MS = 6_000

let cancelling: AbortController | undefined
let session: SignInSession | null = null
let sentTimer: ReturnType<typeof setTimeout> | undefined

/** Notes the server would refuse can't be sent: empty, or mentioning a capture that isn't there. */
export function canSend(note: string, draft: ReportDraft | undefined): boolean {
  return note.trim().length > 0 && unknownTokens(note, (draft?.captures ?? []).map((c) => c.n)).length === 0
}

function sent(): void {
  setState({ phase: 'sent', saved: undefined, editing: false })
  clearTimeout(sentTimer)
  sentTimer = setTimeout(() => {
    const { phase, open, hidden } = getState()
    if (phase === 'sent' && (!open || hidden)) setState({ phase: 'write' })
  }, SENT_MS)
}

export async function send(): Promise<void> {
  const { draft, note, phase, previewMode } = getState()
  if (phase === 'sending' || !draft || !canSend(note, draft)) return
  refreshToken()
  if (!getState().token && !previewMode) return setState({ phase: 'expired', editing: false })
  draft.note = note.trim()
  const cancel = new AbortController()
  cancelling = cancel
  setState({ phase: 'sending', failure: undefined, captureNotice: undefined })
  // Cancelled, turned off, or a newer attempt: this one has nothing to say any more.
  const current = () => cancelling === cancel && getState().phase === 'sending' && getState().draft === draft

  if (!isTokenValid(getState().token, Date.now())) await hydratePreview()
  if (!current()) return
  const { token, previewExpired } = getState()
  if (!token) return setState(previewExpired ? { phase: 'write', editing: false } : { phase: 'failed', failure: 'no_answer' })

  let outcome: SendOutcome
  try {
    outcome = await sendReport({ draft, token: token.token, cancel: cancel.signal })
  } catch (error) {
    log.warn(error)
    outcome = 'failed'
  }
  if (!current()) return
  if (outcome === 'delivered') {
    setState({ draft: undefined, note: '' })
    sent()
  } else if (outcome === 'queued') {
    setState({ phase: 'saved', saved: draft, draft: undefined, note: '', editing: false })
  } else if (outcome === 'unauthorized' && previewMode) {
    setState({ phase: 'write', editing: false })
    expirePreview()
  } else if (outcome === 'unauthorized') {
    clearToken(projectKey())
    setState({ phase: 'expired', token: null, editing: false })
  } else if (outcome === 'failed') {
    setState({ phase: 'failed', failure: 'refused' })
  }
}

/** Must be called synchronously from a click, or the popup is blocked. */
function signIn(thenSend: boolean): void {
  session?.stop()
  const ended = (signInNotice?: string) => {
    session = null
    // The reason is in the drawer.
    setState({ signingIn: false, signInNotice, ...(signInNotice ? { open: true } : {}) })
  }
  session = startSignIn({
    onToken: (token) => {
      ended()
      // Waiting reports are sent as soon as there is a token (see startRetry).
      const { phase } = getState()
      setState({ token, editing: false, phase: phase === 'expired' ? 'write' : phase })
      if (thenSend && phase === 'expired') void send()
    },
    onError: (reason) =>
      ended(
        reason === 'not_member'
          ? "You're not a member of this project, so you can't send requests for it. Ask a project admin to add you, then try again."
          : `Sign-in failed (${reason}). Try again.`,
      ),
    onClosed: () => ended(),
  })
  if (session) setState({ signingIn: true, signInNotice: undefined })
  else ended('The sign-in window was blocked. Allow popups for this site, then try again.')
}

async function edit(): Promise<void> {
  const { saved, token, previewExpired } = getState()
  if (saved) {
    setState({ draft: saved, note: saved.note, saved: undefined })
    void unqueue(saved)
  }
  setState({ phase: 'write', editing: !token || previewExpired, open: true })
}

async function sendWaiting(): Promise<void> {
  setState({ trying: true })
  try {
    await pass()
  } finally {
    setState({ trying: false })
  }
}

export function act(action: LookAction): void {
  switch (action) {
    case 'sign_in':
      return signIn(false)
    case 'sign_in_and_send':
      return signIn(true)
    case 'send':
      return void send()
    case 'cancel':
      cancelling?.abort()
      return setState({ phase: 'write', open: true })
    case 'edit':
      return void edit()
    case 'another':
      setState({ phase: 'write', saved: undefined, editing: false })
      if (!trigger()) ensureDraft()
      return
    case 'send_waiting':
      return void sendWaiting()
  }
}

/** Follows the queue: a waiting report that got through says "Sent", one that was refused comes back as a draft. */
export function startReport(): () => void {
  let delivered = false
  setOnSettled((id, outcome) => {
    delivered = outcome === 'delivered'
    const { saved, phase } = getState()
    if (outcome === 'permanent' && phase === 'saved' && saved && reportId(saved) === id) {
      setState({ phase: 'failed', failure: 'refused', draft: saved, note: saved.note, saved: undefined })
    }
  })
  const unsubscribe = subscribe(({ phase, pending }) => {
    if (pending > 0) delivered = false
    if (phase !== 'saved' || pending > 0) return
    if (delivered) sent()
    else setState({ phase: 'write', saved: undefined })
  })
  return () => {
    setOnSettled(undefined)
    unsubscribe()
    session?.stop()
    session = null
    cancelling?.abort()
    clearTimeout(sentTimer)
  }
}

/** Reports left from before a reload: the bar says they are waiting, unless something is being written. */
export async function showWaiting(): Promise<void> {
  await refreshPending()
  const { pending, phase, note, draft, open } = getState()
  if (pending > 0 && phase === 'write' && !open && note === '' && !draft?.captures.length) setState({ phase: 'saved' })
}
