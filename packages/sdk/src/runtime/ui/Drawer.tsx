// Inside the bar's drawer: the note with its captures, or what is happening to the report.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { unknownTokens } from '@nooted/shared/note'
import type { ReplayApi } from '../../replay/types.ts'
import { removeCapture, startPoint, startRecord } from '../capture/controller.ts'
import { MAX_CAPTURES, type Caret } from '../capture/tokens.ts'
import { loadReplay } from '../preview/load-replay.ts'
import { act, canSend, send } from '../report.ts'
import { getState, setState } from '../state.ts'
import { CaptureRow } from './CaptureRow.tsx'
import { useDictation } from './dictation.ts'
import { Icon, StateIcon } from './icons.tsx'
import { LargeView } from './LargeView.tsx'
import { MAX_NOTE } from './limits.ts'
import type { Look } from './look.ts'
import { useAppState } from './state-hook.ts'

export function Drawer({ look }: { look: Look }) {
  const body = useRef<HTMLDivElement>(null)
  // Opened, or what it shows changed: the note or the main button takes focus. Not Cancel, which a second Enter would press.
  useLayoutEffect(() => {
    const el = body.current
    if (!el) return
    ;(el.querySelector<HTMLElement>('textarea, .button.main:not([disabled])') ?? el).focus({ preventScroll: true })
  }, [look.writing, look.title])
  return (
    <div class="body" role="dialog" aria-label="Request a change" tabIndex={-1} ref={body}>
      {look.writing ? <Form /> : <Message look={look} />}
    </div>
  )
}

function Message({ look }: { look: Look }) {
  const { signingIn, signInNotice, trying } = useAppState()
  const signsIn = look.main?.action === 'sign_in' || look.main?.action === 'sign_in_and_send'
  return (
    <>
      <div class="message" role="status">
        {look.icon && <StateIcon icon={look.icon} />}
        <div>
          <strong>{look.title}</strong>
          {look.body}
        </div>
      </div>
      {signsIn && signInNotice && (
        <p class="note-line alert" role="alert">
          {signInNotice}
        </p>
      )}
      {signsIn && signingIn && (
        <p class="note-line" role="status">
          Waiting for the sign-in window…
        </p>
      )}
      {look.main && (
        <button type="button" class="button main wide" disabled={trying} onClick={() => act(look.main!.action)}>
          {trying ? 'Trying…' : look.main.label}
        </button>
      )}
      {look.others?.map(({ label, action }) => (
        <button key={action} type="button" class="button line" onClick={() => act(action)}>
          {label}
        </button>
      ))}
    </>
  )
}

function Form() {
  const state = useAppState()
  const textarea = useRef<HTMLTextAreaElement>(null)
  // The replay player, loaded on demand once a capture exists (null while loading and when it failed).
  const [replay, setReplay] = useState<ReplayApi | null>(null)
  const [unstyled, setUnstyled] = useState(false)
  const [viewing, setViewing] = useState<number | null>(null)
  const { note, draft, previewMode } = state
  const captures = draft?.captures ?? []
  const hasCaptures = captures.length > 0
  const full = captures.length >= MAX_CAPTURES
  const unknown = unknownTokens(note, captures.map((c) => c.n))
  const viewed = captures.find((c) => c.n === viewing)

  const dictation = useDictation((text) => {
    const current = getState().note
    const joined = current && !/\s$/.test(current) ? `${current} ${text}` : `${current}${text}`
    setState({ note: joined.slice(0, MAX_NOTE) })
  }, true)

  // The caret: where the token ended after a capture, or where it was when the drawer closed. Remembered as it
  // moves, because the field is gone by the time a closing drawer could ask.
  const caret = useRef<Caret | undefined>(undefined)
  const remember = () => {
    const field = textarea.current
    if (field) caret.current = { start: field.selectionStart, end: field.selectionEnd }
  }
  useLayoutEffect(() => {
    const field = textarea.current
    const at = getState().editorCaret
    if (field && at) {
      const end = Math.min(at.end, field.value.length)
      field.setSelectionRange(Math.min(at.start, end), end)
      setState({ editorCaret: undefined })
    }
    remember()
    return () => {
      // A capture hands back a caret of its own.
      if (getState().draft && !getState().editorCaret) setState({ editorCaret: caret.current })
    }
  }, [])

  // Load the player the first time a capture exists. loadReplay shares one request across calls.
  useEffect(() => {
    if (!hasCaptures || replay) return
    let live = true
    loadReplay().then(
      (api) => live && setReplay(api),
      () => {},
    )
    return () => {
      live = false
    }
  }, [hasCaptures, replay])

  const capture = (start: (at?: Caret) => boolean) => () => {
    remember()
    start(caret.current)
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <div
        class="box"
        onClick={(event) => {
          // The whole box is the field, except its buttons. The label does this by itself.
          if (!(event.target as Element).closest('button, textarea, label')) textarea.current?.focus()
        }}
      >
        <label for="nooted-note">{previewMode ? 'Something still off?' : 'What should change?'}</label>
        <textarea
          id="nooted-note"
          ref={textarea}
          rows={2}
          maxLength={MAX_NOTE}
          value={note}
          placeholder={previewMode ? 'Say what, or show it' : 'Describe it, or show it'}
          onInput={(event) => {
            setState({ note: event.currentTarget.value })
            remember()
          }}
          onSelect={remember}
          onKeyUp={remember}
          onPointerUp={remember}
          onBlur={remember}
        />
        <div class="tools">
          <button type="button" class="tool" disabled={full} onClick={capture(startPoint)}>
            <Icon name="screenshot" size={18} />
            Screenshot
          </button>
          <button type="button" class="tool" disabled={full} onClick={capture(startRecord)}>
            <Icon name="record" size={18} />
            Record
          </button>
          {dictation.supported && (
            <button
              type="button"
              class={dictation.listening ? 'round mic on' : 'round mic'}
              aria-label={dictation.listening ? 'Stop voice input' : 'Start voice input'}
              title={dictation.listening ? 'Stop voice input' : 'Speak instead of typing'}
              aria-pressed={dictation.listening}
              onClick={dictation.toggle}
            >
              <Icon name="mic" size={18} />
            </button>
          )}
        </div>
      </div>
      {hasCaptures && (
        <ul class="rows" aria-label="Captures">
          {captures.map((c) => (
            <CaptureRow
              key={c.n}
              capture={c}
              api={replay}
              onOpen={() => setViewing(c.n)}
              onRemove={() => removeCapture(c.n)}
              onStyleViolation={() => setUnstyled(true)}
            />
          ))}
        </ul>
      )}
      {full && <p class="note-line">Up to {MAX_CAPTURES} captures per request</p>}
      {unknown.length > 0 && (
        <p class="note-line alert" role="alert">
          The note mentions {unknown.map((n) => `[${n}]`).join(', ')}, but there's no capture with that number. Remove it from the
          note or add a capture.
        </p>
      )}
      {state.captureNotice && <p class="note-line" role="status">{state.captureNotice}</p>}
      {unstyled && <p class="note-line" role="status">Previews may look unstyled because of this site's security policy.</p>}
      {dictation.message && <p class="note-line" role="status">{dictation.message}</p>}
      <button type="submit" class="button main wide" disabled={!canSend(note, draft)}>
        Send
      </button>
      {previewMode && <p class="note-line">It’s added to the request you’re reviewing.</p>}
      {viewed && <LargeView capture={viewed} api={replay} onClose={() => setViewing(null)} onStyleViolation={() => setUnstyled(true)} />}
    </form>
  )
}
