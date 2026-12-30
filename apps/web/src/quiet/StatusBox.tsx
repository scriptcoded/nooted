import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { CurrentReply, ReplyOption } from '@nooted/shared/agent-reply'
import type { RequestKind, RequestStatusView } from '@nooted/shared/request-status'
import type { StatusEvent } from '@nooted/shared/rounds'
import { api } from '../api.ts'
import { meQuery, toApiError } from '../queries.ts'
import { reopenTo, useRequestActions } from './actions.ts'
import { addImages, AttachButton, AttachedImages } from './Attach.tsx'
import { Button, cx, ErrorLine, Icon, SplitButton, StatusSign } from './ui.tsx'
import { usePause } from './usePause.ts'

export const MAX_COMMENT_LENGTH = 4000

/** Unsent text and images per request, so looking at another request doesn't lose them. */
const drafts = new Map<string, string>()
const draftImages = new Map<string, File[]>()

const COMMENTS = { retry: 'Try again.', ask_restart: 'The preview isn’t responding. Please get it running again.' }
const MAIN_LABELS = { retry: 'Try again', ask_restart: 'Ask for a restart' }

const PREVIEW_ERRORS: Record<string, string> = {
  no_preview: 'This request has no preview that can be opened yet.',
  request_finished: 'This request is finished, so its preview is closed.',
  preview_connecting: 'The preview is still connecting. Try again in a moment.',
}

/** Where the agent's question is shown and can be answered: something is awaited from a person, or no agent says what it does. */
export const ANSWERABLE: RequestKind[] = ['question', 'review', 'start', 'idle']

/** The choice of writing the answer oneself, next to the positions of the agent's options. */
const OWN = -1

interface StatusBoxProps {
  projectId: string
  itemId: string
  view: RequestStatusView
  round: number | null
  /** What the agent has said that is still open. */
  reply: CurrentReply | null
  history: StatusEvent[]
  /** A feedback link can be made for the preview. */
  canOpenPreview: boolean
}

export function StatusBox({ projectId, itemId, view, round, reply, history, canOpenPreview }: StatusBoxProps) {
  const [draft, setDraft] = useState(() => drafts.get(itemId) ?? '')
  const field = useRef<HTMLTextAreaElement>(null)
  const change = (text: string) => {
    if (text) drafts.set(itemId, text)
    else drafts.delete(itemId)
    setDraft(text)
  }
  const [images, setImages] = useState(() => draftImages.get(itemId) ?? [])
  const [imageError, setImageError] = useState<string | null>(null)
  const changeImages = (files: File[]) => {
    if (files.length) draftImages.set(itemId, files)
    else draftImages.delete(itemId)
    setImages(files)
  }
  const attach = (added: File[]) => {
    const next = addImages(images, added)
    setImageError(next.error)
    changeImages(next.files)
  }
  // A choice belongs to one comment, and is forgotten as soon as that comment's options are gone.
  const [picked, setPicked] = useState<{ commentId: string; choice: number } | null>(null)
  const offered = ANSWERABLE.includes(view.kind) && reply?.options ? { commentId: reply.askedIn!, list: reply.options } : null
  if (picked && picked.commentId !== offered?.commentId) setPicked(null)
  // Text that is already written is an answer in the person's own words.
  const choice = !offered ? null : picked?.commentId === offered.commentId ? picked.choice : draft ? OWN : null
  const selected = choice === null || choice === OWN ? null : (offered!.list[choice]?.label ?? null)
  const { run, busy, error } = useRequestActions(projectId, itemId, () => {
    change('')
    changeImages([])
    setImageError(null)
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
  }, [draft, choice])

  // What every way of sending sends.
  const written = draft.trim()
  const text = offered ? (selected ?? (choice === OWN ? written : '')) : written
  const tooLong = text.length > MAX_COMMENT_LENGTH
  const start = view.main === 'start'
  const sends = text !== '' || images.length > 0
  const comment = () => {
    if (sends && !tooLong && !busy) run({ do: 'comment', body: text, images })
  }
  const finished = view.kind === 'done' || view.kind === 'dismissed'
  const [writing, setWriting] = useState(false)
  if (finished && !writing && !draft && !images.length) {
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
        <div className="flex items-center gap-2">
          <Button variant="quiet" onClick={() => setWriting(true)} data-testid="write-comment">
            Comment
          </Button>
          {view.kind === 'dismissed' && (
            <Button variant="outline" disabled={busy} onClick={() => run({ do: 'status', status: reopenTo('dismissed', history) })} data-testid="reopen-button">
              Reopen
            </Button>
          )}
        </div>
        {error && <ErrorLine>{error}</ErrorLine>}
      </div>
    )
  }
  // The question is in the foreground; everything else the box says about a state is quieter.
  const asks = !!reply?.question && view.text.startsWith(reply.question)
  const input = (
    <textarea
      ref={field}
      autoFocus={finished && writing}
      rows={offered ? 2 : 1}
      value={draft}
      onChange={(e) => change(e.target.value)}
      onKeyDown={(e) => {
        // Ctrl+Enter (Cmd+Enter on a Mac) sends a comment. Never starts or approves anything, and not while an IME is composing.
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
          e.preventDefault()
          comment()
        }
      }}
      aria-label={offered ? 'Your own answer' : start ? 'Your answer to the agent' : 'Comment'}
      aria-invalid={tooLong || undefined}
      data-testid="comment-input"
      placeholder={view.placeholder}
      className={cx('max-h-[calc(12em+8px)] w-full resize-none outline-none!', offered ? 'pr-3 pb-2.5 pl-[42px]' : 'p-1')}
    />
  )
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
          if (!e.currentTarget.contains(target) || target.closest('button, a, textarea, label, img') || getSelection()?.isCollapsed === false) return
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
            {view.text && <p className={cx('wrap-anywhere', !asks && 'text-muted-foreground tabular-nums')}>{view.text}</p>}
          </div>
        </div>
        {offered ? (
          <Options
            name={`answer-${itemId}`}
            list={offered.list}
            choice={choice}
            onChoose={(c) => setPicked({ commentId: offered.commentId, choice: c })}
            onOwn={() => setTimeout(() => field.current?.focus())}
          >
            {choice === OWN && input}
          </Options>
        ) : (
          input
        )}
        {images.length > 0 && <AttachedImages files={images} onRemove={(i) => changeImages(images.filter((_, n) => n !== i))} />}
        {imageError && !error && <ErrorLine>{imageError}</ErrorLine>}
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
          <div className="flex items-center gap-1">
            <AttachButton onAdd={attach} />
            {!start && (
              <Button type="submit" variant="quiet" blocked={!sends || tooLong || busy} data-testid="comment-submit">
                Comment
              </Button>
            )}
          </div>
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
                onClick={() => run({ do: 'start', answer: text, images })}
                data-testid="start-work-button"
                moreLabel="More ways to send"
                item={{
                  label: 'Send but don’t start work',
                  note: sends ? 'The agent can reply, but changes nothing yet' : offered ? 'Choose or write an answer first' : 'Write an answer first',
                  disabled: !sends,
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
                onRetry={() => run({ do: 'comment', body: text || COMMENTS[view.main as keyof typeof COMMENTS], images })}
                onApprove={view.approve === 'regardless' ? () => run({ do: 'approve' }) : null}
                round={round}
              />
            )}
          </div>
        </div>
      </form>
      {view.hint && (
        <p id="status-hint" className="px-4 text-small text-muted-foreground">
          {start && text ? `Start work sends ${selected ? 'the selected answer' : 'this answer'}, and the agent begins.` : view.hint}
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

/** The agent's options, one under the other, and last the way to answer otherwise. Choosing sends nothing. */
function Options({
  name,
  list,
  choice,
  onChoose,
  onOwn,
  children,
}: {
  name: string
  list: ReplyOption[]
  choice: number | null
  onChoose: (choice: number) => void
  /** Writing oneself was chosen with a pointer, so the field can take the focus. */
  onOwn: () => void
  /** The field, while writing oneself is chosen. */
  children: ReactNode
}) {
  const box = (on: boolean) => cx('rounded-option border border-solid', on ? 'border-foreground bg-accent' : 'border-muted-foreground')
  const row = 'flex min-h-[calc(var(--nt-control)+4px)] cursor-pointer items-center gap-3 px-3 py-1.5'
  const radio = (value: number) => (
    <input type="radio" name={name} checked={choice === value} onChange={() => onChoose(value)} className="m-0 size-[18px] shrink-0 cursor-pointer appearance-none rounded-full border-[1.5px] border-solid border-muted-foreground checked:border-foreground checked:bg-[radial-gradient(circle,var(--nt-text)_0_4px,transparent_4.5px)]" />
  )
  return (
    <div role="radiogroup" aria-label="Your answer to the agent" className="flex flex-col gap-1.5">
      {list.map((o, i) => (
        <label key={o.label} className={cx(row, box(choice === i))}>
          {radio(i)}
          <span className="min-w-0 wrap-anywhere">
            {o.label}
            {(o.note || o.recommended) && (
              <span className="block text-second text-muted-foreground">{[o.recommended && 'Recommended.', o.note].filter(Boolean).join(' ')}</span>
            )}
          </span>
        </label>
      ))}
      <div className={box(choice === OWN)}>
        {/* A click from the keyboard has no count: the arrow keys must be able to pass through here. */}
        <label className={cx(row, 'text-muted-foreground italic')} onClick={(e) => e.detail > 0 && onOwn()}>
          {radio(OWN)}
          Answer in your own words…
        </label>
        {children}
      </div>
    </div>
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
