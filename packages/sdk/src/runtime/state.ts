// Tiny app state store shared by the trigger code and the Preact UI.
import type { Capture } from '@nooted/shared'
import type { StoredToken } from './auth/token.ts'

/** The report being written. A stable object per report; the re-send cache is keyed by it. */
export interface ReportDraft {
  note: string
  captures: Capture[]
  /** The highest capture number issued in this report, so numbers aren't reused after a removal. */
  lastN: number
  /** Date.now() when the report was started (ms). */
  openedAt: number
  /** location.href when the report was started. */
  url: string
}

export interface AppState {
  /** The bar's drawer is open. Kept while hidden or capturing, so the same thing comes back. */
  open: boolean
  /** Only the tab is showing. */
  hidden: boolean
  /** Where the report is on its way; `write` until Send. */
  phase: Phase
  /** Why `failed`: nooted refused the report, or didn't answer. */
  failure?: 'refused' | 'no_answer'
  /** The report being written, as it will be sent. Kept until it is sent or waiting in the queue. */
  draft?: ReportDraft
  /** The last report put in the queue, while this page still has it: it can be edited until it is sent. */
  saved?: ReportDraft
  /** Edit was chosen while signed out: the form shows anyway. */
  editing?: boolean
  /** The sign-in window is open. */
  signingIn?: boolean
  /** Why signing in didn't work. */
  signInNotice?: string
  /** "Try now" is trying. */
  trying?: boolean
  /** The note being written. Lives here (not in the component) so it survives the switch to sign-in and back. */
  note: string
  /** The upload token for this tab, null when signed out. Set when the window opens, on sign-in and on sign-out. */
  token: StoredToken | null
  /** Reports waiting to upload. */
  pending: number
  /** A capture is being taken (the bar shows Cancel and Done or Stop): Point or Record. Set by capture/controller.ts. */
  captureMode?: { kind: 'point'; selected: number } | { kind: 'record'; startedAt: number }
  /** A note about the capture just added (a mark left the page, or the capture failed). Shown in the drawer. */
  captureNotice?: string
  /** Where the caret goes when the note next shows (after a capture, or reopening the drawer). */
  editorCaret?: { start: number; end: number }
  /** Show the bar when nothing is being written (`init({ button: false })` turns it off). */
  button: boolean
  /** This tab was opened from a request in Nooted with a preview token: no sign-in, the bar is always shown. */
  previewMode: boolean
  /** The preview token was rejected (expired, replaced or ended). */
  previewExpired?: boolean
}

export type Phase = 'write' | 'sending' | 'sent' | 'saved' | 'failed' | 'expired'

type Listener = (state: AppState) => void

let state: AppState = { open: false, hidden: false, phase: 'write', note: '', token: null, pending: 0, button: true, previewMode: false }
const listeners = new Set<Listener>()

export function getState(): AppState {
  return state
}

export function setState(patch: Partial<AppState>): void {
  state = { ...state, ...patch }
  for (const listener of [...listeners]) listener(state)
}

export function subscribe(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
