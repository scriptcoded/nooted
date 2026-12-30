// What the bar and the drawer say in each state. Pure: the wording is tested without a browser.
import type { AppState } from '../state.ts'

export type LookIcon = 'spin' | 'ok' | 'wait' | 'alert'
export type LookAction = 'sign_in' | 'sign_in_and_send' | 'send' | 'cancel' | 'edit' | 'another' | 'send_waiting'

export interface LookButton {
  label: string
  action: LookAction
}

export interface Look {
  icon?: LookIcon
  /** The bar's title and the quieter text after it. */
  bar: string
  sub: string
  /** The one thing to do, in the bar in place of Screenshot and Record. */
  act?: LookButton
  /** The note form is shown. Otherwise the drawer has a title, a text and up to three buttons. */
  writing: boolean
  title?: string
  body?: string
  main?: LookButton
  others?: LookButton[]
}

export type LookInput = Pick<AppState, 'phase' | 'token' | 'previewMode' | 'previewExpired' | 'pending' | 'note' | 'draft' | 'editing' | 'saved' | 'failure'> & {
  online: boolean
}

const captures = (n: number): string => (n === 0 ? '' : n === 1 ? '1 capture' : `${n} captures`)

const EDIT: LookButton = { label: 'Edit', action: 'edit' }
const ANOTHER: LookButton = { label: 'Request another change', action: 'another' }

export const hasDraft = (state: Pick<AppState, 'note' | 'draft'>): boolean => state.note.trim() !== '' || (state.draft?.captures.length ?? 0) > 0

export function look(state: LookInput): Look {
  const { phase, previewMode, pending } = state
  const draft = hasDraft(state)
  const kept = draft ? 'Draft kept' : ''

  if (phase === 'sending') {
    return {
      icon: 'spin',
      bar: 'Sending',
      sub: captures(state.draft?.captures.length ?? 0),
      writing: false,
      title: 'Sending your request',
      body: 'You can keep using the page.',
      others: [{ label: 'Cancel', action: 'cancel' }],
    }
  }
  if (phase === 'sent') {
    return {
      icon: 'ok',
      bar: 'Sent',
      sub: '',
      writing: false,
      title: 'Sent',
      body: previewMode ? 'It’s added to the request you’re reviewing.' : 'Nothing changes until someone starts the work.',
      others: [ANOTHER],
    }
  }
  if (previewMode && state.previewExpired && !state.editing) {
    return {
      icon: 'alert',
      bar: 'Access ended',
      sub: kept,
      writing: false,
      title: 'Your access to this preview has ended',
      body: `It lasts 4 hours. Open the preview again from nooted to go on.${draft ? ' What you wrote is still here.' : ''}`,
      others: draft ? [EDIT] : [],
    }
  }
  if (phase === 'expired' || (phase === 'saved' && !state.token && !previewMode)) {
    const act: LookButton = { label: 'Sign in', action: 'sign_in_and_send' }
    return {
      icon: 'alert',
      bar: 'You’re signed out',
      sub: phase === 'expired' ? kept : 'Waiting to send',
      act,
      writing: false,
      title: 'You’ve been signed out',
      body: 'Sign in again and your request is sent.',
      main: { ...act, label: 'Sign in and send' },
      others: phase === 'expired' || state.saved ? [EDIT] : [],
    }
  }
  if (phase === 'failed') {
    const act: LookButton = { label: 'Try again', action: 'send' }
    return {
      icon: 'alert',
      bar: 'Couldn’t send',
      sub: 'Draft kept',
      act,
      writing: false,
      title: 'Couldn’t send your request',
      body: `${state.failure === 'refused' ? 'nooted didn’t accept it.' : 'nooted didn’t answer.'} Everything you wrote and captured is still here.`,
      main: act,
      others: [EDIT],
    }
  }
  if (phase === 'saved') {
    const why = state.online ? 'nooted isn’t answering.' : 'You’re offline.'
    const what = pending > 1 ? `Your ${pending} requests are` : 'Your request is'
    return {
      icon: 'wait',
      bar: 'Waiting to send',
      sub: state.online ? '' : 'You’re offline',
      writing: false,
      title: 'Saved on this device',
      body: `${why} ${what} sent by ${pending > 1 ? 'themselves' : 'itself'} when ${state.online ? 'it’s' : 'you’re'} back.`,
      main: { label: 'Try now', action: 'send_waiting' },
      others: state.saved ? [EDIT, ANOTHER] : [ANOTHER],
    }
  }
  if (!state.token && !previewMode && !state.editing) {
    const act: LookButton = { label: 'Sign in', action: 'sign_in' }
    return {
      bar: 'Request a change',
      sub: kept || 'Sign in first',
      act,
      writing: false,
      title: 'Sign in to request a change',
      body: `Use your nooted account.${draft ? ' What you wrote is still here.' : ''}`,
      main: act,
    }
  }
  return {
    bar: 'Request a change',
    sub: draft ? 'Draft' : pending > 0 ? `${pending} waiting to send` : previewMode ? 'On the request you’re reviewing' : '',
    writing: true,
  }
}

/** The accessible name of the title and the tab. */
export function lookName(state: LookInput): string {
  const { bar } = look(state)
  return `nooted: ${bar}${hasDraft(state) && state.phase !== 'sending' ? ', draft kept' : ''}`
}
