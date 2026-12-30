import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { RequestKind, RequestStatusView } from '@nooted/shared/request-status'
import { api } from '../api.ts'
import { meQuery, toApiError } from '../queries.ts'
import { useRequestActions } from './actions.ts'
import { Button, cx, ErrorLine, Icon, SplitButton, StatusSign } from './ui.tsx'
import { usePause } from './usePause.ts'

export const MAX_COMMENT_LENGTH = 4000

/** Unsent text per request, so looking at another request doesn't lose it. */
const drafts = new Map<string, string>()

const COMMENTS = { retry: 'Try again.', ask_restart: 'The preview isn’t responding. Please get it running again.' }
const MAIN_LABELS = { retry: 'Try again', ask_restart: 'Ask for a restart' }

const PREVIEW_ERRORS: Record<string, string> = {
  no_preview: 'This request has no preview that can be opened yet.',
  request_finished: 'This request is finished, so its preview is closed.',
  preview_connecting: 'The preview is still connecting. Try again in a moment.',
}

/** Where the agent's suggested answers can be picked: something is awaited from a person, or no agent says what it does. */
const ANSWERABLE: RequestKind[] = ['question', 'review', 'start', 'idle']

/** The answers suggested with the latest comment, when an agent wrote it. */
export interface Answers {
  commentId: string
  list: string[]
}

interface StatusBoxProps {
  projectId: string
  itemId: string
  view: RequestStatusView
  round: number | null
  /** What the agent said last, shown when it is what the person has to react to. */
  agentSaid: string | null
  answers: Answers | null
  /** A feedback link can be made for the preview. */
  canOpenPreview: boolean
}

export function StatusBox({ projectId, itemId, view, round, agentSaid, answers, canOpenPreview }: StatusBoxProps) {
  const [draft, setDraft] = useState(() => drafts.get(itemId) ?? '')
  const field = useRef<HTMLTextAreaElement>(null)
  const change = (text: string) => {
    if (text) drafts.set(itemId, text)
    else drafts.delete(itemId)
    setDraft(text)
  }
  // The selected answer belongs to one comment, and is forgotten as soon as that comment's answers are gone.
  const [picked, setPicked] = useState<{ commentId: string; answer: string } | null>(null)
  const offered = ANSWERABLE.includes(view.kind) ? answers : null
  if (picked && picked.commentId !== offered?.commentId) setPicked(null)
  const selected = offered && picked?.commentId === offered.commentId ? picked.answer : null
  const { run, busy, error } = useRequestActions(projectId, itemId, () => {
    change('')
    setPicked(null)
  })
  const preview = useOpenPreview(projectId, itemId)
  const isAdmin = useQuery(meQuery).data?.isAdmin === true
  // Also before the runner has heard of the pause: a step held by a limit is not to be run past it.
  const paused = usePause().paused !== null

  // One line, growing with the text up to the height set in the class (8 lines).
  useEffect(() => {
    const el = field.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [draft])

  // What every way of sending sends.
  const written = draft.trim()
  const text = [selected, written].filter(Boolean).join('\n\n')
  const tooLong = text.length > MAX_COMMENT_LENGTH
  const start = view.main === 'start'
  const comment = () => {
    if (text && !tooLong && !busy) run({ do: 'comment', body: text })
  }
  const finished = view.kind === 'done' || view.kind === 'dismissed'
  const [writing, setWriting] = useState(false)
  if (finished && !writing && !draft) {
    return (
      <div data-testid="status-box" data-kind={view.kind} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3 rounded-box border border-border p-3 pl-4">
        <div className="flex flex-[1_1_260px] items-start gap-3">
          <StatusSign icon={view.icon} />
          <div>
            <strong role="status" data-testid="status-title" className="block text-status font-semibold">
              {view.title}
            </strong>
            <p className="text-muted-foreground">{view.text}</p>
          </div>
        </div>
        <Button variant="quiet" onClick={() => setWriting(true)} data-testid="write-comment">
          Comment
        </Button>
      </div>
    )
  }
  const says = (view.kind === 'question' || view.kind === 'review' || offered) && agentSaid

  return (
    <div className="flex flex-col gap-2">
      <form
        data-testid="status-box"
        data-kind={view.kind}
        onSubmit={(e) => {
          e.preventDefault()
          comment()
        }}
        onClick={(e) => {
          // The whole box is the field, except its buttons and links, a menu opened from it, and text being selected.
          const target = e.target as HTMLElement
          if (!e.currentTarget.contains(target) || target.closest('button, a, textarea') || getSelection()?.isCollapsed === false) return
          field.current?.focus()
        }}
        className="flex cursor-text flex-col gap-2.5 rounded-box border border-solid border-border bg-card p-box focus-within:border-muted-foreground"
      >
        <div className="flex items-start gap-2.5 px-1 pt-0.5">
          <StatusSign icon={view.icon} />
          <div className="min-w-0 flex-1">
            {/* Only the title is announced: the text below counts seconds. */}
            <strong role="status" data-testid="status-title" className="block text-status font-semibold">
              {view.title}
            </strong>
            {says ? (
              <p className={view.kind === 'question' || offered ? 'line-clamp-6 whitespace-pre-line wrap-anywhere' : 'line-clamp-3 text-muted-foreground wrap-anywhere'}>{says}</p>
            ) : (
              view.text && <p className="text-muted-foreground tabular-nums">{view.text}</p>
            )}
          </div>
        </div>
        {offered && (
          <div role="group" aria-label="Answers to the agent" className="flex flex-wrap gap-2 px-1">
            {offered.list.map((answer) => (
              <AnswerButton
                key={answer}
                selected={answer === selected}
                onClick={() => setPicked(answer === selected ? null : { commentId: offered.commentId, answer })}
              >
                {answer}
              </AnswerButton>
            ))}
          </div>
        )}
        <textarea
          ref={field}
          autoFocus={finished && writing}
          rows={1}
          value={draft}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            // Ctrl+Enter (Cmd+Enter on a Mac) sends a comment. Never starts or approves anything, and not while an IME is composing.
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault()
              comment()
            }
          }}
          aria-label={start ? 'Your answer to the agent' : 'Comment'}
          aria-invalid={tooLong || undefined}
          data-testid="comment-input"
          placeholder={view.placeholder}
          className="max-h-[calc(12em+8px)] w-full resize-none p-1 outline-none!"
        />
        {tooLong && <ErrorLine>{`This is ${text.length - MAX_COMMENT_LENGTH} characters too long.`}</ErrorLine>}
        {(error ?? preview.error) && <ErrorLine>{error ?? preview.error}</ErrorLine>}
        {preview.blockedUrl && (
          <p className="px-1 text-second">
            Your browser blocked the new tab.{' '}
            <a href={preview.blockedUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
              Open the preview here
            </a>
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {start ? (
            <span />
          ) : (
            <Button type="submit" variant="quiet" blocked={!text || tooLong || busy} className="-ml-2" data-testid="comment-submit">
              Comment
            </Button>
          )}
          <div className="flex items-center gap-2 max-[760px]:w-full max-[760px]:flex-wrap max-[760px]:[&>button]:flex-1">
            {isAdmin && !paused && view.runAnyway && (
              <Button variant="outline" disabled={busy || view.runAnyway === 'pressed'} onClick={() => run({ do: 'run_anyway' })} className="disabled:opacity-60" data-testid="run-anyway">
                Run anyway
              </Button>
            )}
            {view.approve === 'blocked' && (
              <Button blocked aria-describedby="status-hint" data-testid="approve-button">
                Approve
              </Button>
            )}
            {view.approve === 'offered' && (
              <Button variant="outline" disabled={busy} onClick={() => run({ do: 'approve' })} data-testid="approve-button">
                Approve
              </Button>
            )}
            {canOpenPreview && (
              <Button variant={view.main === 'open_preview' ? 'main' : 'outline'} disabled={preview.busy} onClick={preview.open} data-testid="open-preview">
                Open preview
              </Button>
            )}
            {start && (
              <SplitButton
                disabled={busy || tooLong}
                onClick={() => run({ do: 'start', answer: text })}
                data-testid="start-work-button"
                moreLabel="More ways to send"
                item={{
                  label: 'Send but don’t start work',
                  note: text ? 'The agent can reply, but changes nothing yet' : 'Write an answer first',
                  disabled: !text,
                  onSelect: comment,
                  testId: 'send-only',
                }}
              >
                Start work
              </SplitButton>
            )}
            {(view.main === 'retry' || view.main === 'ask_restart') && (
              <RetryButton
                label={MAIN_LABELS[view.main]}
                busy={busy || tooLong}
                // What the person wrote says more than the standard text.
                onRetry={() => run({ do: 'comment', body: text || COMMENTS[view.main as keyof typeof COMMENTS] })}
                onApprove={view.approve === 'regardless' ? () => run({ do: 'approve' }) : null}
                round={round}
              />
            )}
          </div>
        </div>
      </form>
      {view.hint && (
        <p id="status-hint" className="px-4 text-small text-muted-foreground">
          {start && text ? `Start work sends ${selected ? (written ? 'the selected answer and your text' : 'the selected answer') : 'this answer'}, and the agent begins.` : view.hint}
        </p>
      )}
    </div>
  )
}

function RetryButton({ label, busy, onRetry, onApprove, round }: { label: string; busy: boolean; onRetry: () => void; onApprove: (() => void) | null; round: number | null }) {
  if (!onApprove) {
    return (
      <Button variant="main" disabled={busy} onClick={onRetry} data-testid="retry-button">
        {label}
      </Button>
    )
  }
  return (
    <SplitButton
      disabled={busy}
      onClick={onRetry}
      data-testid="retry-button"
      moreLabel="More choices"
      item={{
        label: 'Approve regardless',
        note: `Runs the tests and merges ${round ? `round ${round}` : 'the change'}, even if nobody has tried it`,
        onSelect: onApprove,
        testId: 'approve-regardless',
      }}
    >
      {label}
    </SplitButton>
  )
}

/** A choice, not an action: it looks like the other outline buttons, and the check marks the selected one. */
function AnswerButton({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={cx(
        // The room for the check is there on both sides all the time, so selecting moves nothing.
        'relative min-h-control max-w-full rounded-button border border-solid px-8 py-1.5 font-medium wrap-anywhere',
        selected ? 'border-foreground bg-accent shadow-[inset_0_0_0_1px_var(--nt-text)]' : 'border-muted-foreground hover:bg-accent',
      )}
    >
      {selected && <Icon name="check" size={16} className="absolute top-1/2 left-2.5 -translate-y-1/2" />}
      {children}
    </button>
  )
}

/** Opens the preview signed in as the viewer for 4 hours, so reports sent there land on this request. */
function useOpenPreview(projectId: string, itemId: string) {
  const [error, setError] = useState<string | null>(null)
  const [blockedUrl, setBlockedUrl] = useState<string | null>(null)
  const mutation = useMutation({
    mutationFn: async (_tab: Window | null) => {
      const res = await api.projects[':id'].feedback[':itemId']['preview-token'].$post({ param: { id: projectId, itemId } })
      if (!res.ok) throw await toApiError(res)
      return res.json()
    },
    onSuccess: ({ url }, tab) => {
      if (!tab) return setBlockedUrl(url)
      tab.opener = null
      tab.location.href = url
    },
    onError: (err, tab) => {
      tab?.close()
      setError(PREVIEW_ERRORS[err.message] ?? `The preview couldn’t be opened. ${err.message}`)
    },
  })
  return {
    error,
    blockedUrl,
    busy: mutation.isPending,
    open: () => {
      setError(null)
      setBlockedUrl(null)
      // Opened at once so pop-up blockers allow it; it gets its address when the link is ready.
      mutation.mutate(window.open('about:blank', '_blank'))
    },
  }
}
