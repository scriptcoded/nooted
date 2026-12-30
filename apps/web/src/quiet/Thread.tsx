import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Round, Thread as ThreadData, ThreadEntry } from '@nooted/shared/rounds'
import { agentName } from '@nooted/shared/agent-reply'
import { requestTitle } from '@nooted/shared/request-status'
import { plainText, renderMarkdown, type Refs } from './markdown.ts'
import { PictureButton } from './PictureButton.tsx'
import { PictureDialog } from './PictureDialog.tsx'
import { span, when } from './time.ts'
import { picturesOf, type Comment, type Picture, type StatusEvent } from './types.ts'
import { AgentMark, Icon } from './ui.tsx'

type Entry = ThreadEntry<Comment>

interface Context {
  projectId: string
  itemId: string
  onOpen: (p: Picture) => void
  /** The messages that are never cut: what was said last. */
  fresh: Set<string>
  /** The message whose question the box is asking. */
  asking: string | null
}

/** The rounds, newest first, then the request they came from. */
export function Thread({ projectId, itemId, thread, asking, details }: { projectId: string; itemId: string; thread: ThreadData<Comment>; asking: string | null; details: ReactNode }) {
  const [picture, setPicture] = useState<Picture | null>(null)
  // The newest message, and every reply of the agent since a person last wrote.
  const comments = [...thread.request, ...thread.rounds.flatMap((r) => r.entries)].flatMap((e) => (e.kind === 'comment' ? [e.comment] : []))
  const since = comments.slice(comments.findLastIndex((c) => c.authorKind !== 'agent') + 1)
  const ctx: Context = { projectId, itemId, onOpen: setPicture, asking, fresh: new Set([...since, ...comments.slice(-1)].map((c) => c.id)) }
  const [newest, ...older] = [...thread.rounds].reverse()
  const { request } = thread
  const first = request[0]?.at
  return (
    <div className="mt-3 flex flex-col" data-testid="thread">
      {newest && (
        <section aria-labelledby={`round-${newest.n}`} data-testid="round" className="pb-6">
          <Heading id={`round-${newest.n}`} big time={roundTime(newest)}>
            Round {newest.n}
          </Heading>
          <Entries ctx={ctx} entries={newest.entries} round={newest.n} />
        </section>
      )}
      {older.map((r) => (
        <OlderRound key={r.n} ctx={ctx} round={r} />
      ))}
      <section id="request" aria-labelledby="request-heading" data-testid="request-section" className={newest ? 'scroll-mt-4 border-t border-solid border-border pt-[22px]' : 'scroll-mt-4'}>
        <Heading id="request-heading" time={first === undefined ? '' : span(first, request.at(-1)!.at)}>
          Request
        </Heading>
        <Entries ctx={ctx} entries={request} round={null} />
        {details}
      </section>
      <PictureDialog projectId={projectId} itemId={itemId} picture={picture} onClose={() => setPicture(null)} />
    </div>
  )
}

const roundTime = (r: Round<Comment>) => (r.answeredAt === null ? `Started ${when(r.startedAt)}` : span(r.startedAt, r.answeredAt))

function Heading({ id, big, time, children }: { id: string; big?: boolean; time: string; children: ReactNode }) {
  return (
    <div className="mb-3 flex items-baseline gap-3">
      <h2 id={id} className={big ? 'text-round font-semibold tracking-[-0.015em]' : 'text-status font-medium'}>
        {children}
      </h2>
      <span className="text-small text-muted-foreground">{time}</span>
    </div>
  )
}

function OlderRound({ ctx, round }: { ctx: Context; round: Round<Comment> }) {
  // Its contents, and with them the recordings, only exist once it has been opened.
  const [open, setOpen] = useState(false)
  const last = round.entries.findLast((e) => e.kind === 'comment' && e.comment.authorKind === 'agent')
  const summary = last?.kind === 'comment' ? (last.comment.summary ?? requestTitle(plainText(last.comment.body.replace(/\[img\d+\]/g, '')))) : 'No answer from the agent'
  return (
    <details data-testid="older-round" className="group border-t border-solid border-border" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex min-h-12 items-center gap-3">
        <h2 className="shrink-0 text-status font-medium">Round {round.n}</h2>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary}</span>
        <Icon name="chevron" className="-rotate-90 group-open:rotate-0" />
      </summary>
      {open && (
        <div className="pt-1 pb-7">
          <p className="mb-3 text-small text-muted-foreground">{roundTime(round)}</p>
          <Entries ctx={ctx} entries={round.entries} round={round.n} />
        </div>
      )}
    </details>
  )
}

/** Newest first, with the pictures beside the text on wide screens. */
function Entries({ ctx, entries, round }: { ctx: Context; entries: Entry[]; round: number | null }) {
  const newestFirst = [...entries].reverse()
  const pictures = newestFirst.flatMap((e) => (e.kind === 'comment' ? picturesOf(e.comment) : []))
  return (
    <div className="flex flex-wrap gap-x-8 gap-y-5">
      <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-5">
        {newestFirst.map((e, i) =>
          e.kind === 'comment' ? (
            <CommentArticle key={e.comment.id} ctx={ctx} comment={e.comment} />
          ) : (
            <p key={`event-${e.at}-${i}`} data-testid="status-event" className="text-second text-muted-foreground">
              {eventText(e.event, round)}
            </p>
          ),
        )}
      </div>
      {pictures.length > 0 && (
        <div className="flex shrink-0 flex-col gap-3 max-[640px]:w-full max-[640px]:flex-row max-[640px]:flex-wrap">
          {pictures.map((p, i) => (
            <PictureButton key={i} projectId={ctx.projectId} itemId={ctx.itemId} picture={p} onOpen={ctx.onOpen} />
          ))}
        </div>
      )}
    </div>
  )
}

function eventText(e: StatusEvent, round: number | null): string {
  const by = e.byKind === 'agent' ? agentName(e.by) : e.by
  const at = when(e.at)
  const what = round ? `round ${round}` : 'the request'
  switch (e.to) {
    case 'approved':
      return `${by} approved ${what}${e.noPreview ? ' without a preview' : ''} at ${at}`
    case 'in_progress':
      if (e.from === 'new') return e.byKind === 'agent' ? `${by} started the work at ${at}` : `${by} pressed Start work at ${at}`
      if (e.from === 'approved')
        return e.byKind === 'agent'
          ? `The approval was withdrawn at ${at}, because the agent commented or changed the preview. It needs a new approval.`
          : `${by} withdrew the approval at ${at}`
      return `${by} reopened the request at ${at}`
    case 'done':
      return `${by} marked this Done at ${at}`
    case 'dismissed':
      return `${by} dismissed the request at ${at}`
    default:
      return `${by} set this back to New at ${at}`
  }
}

function CommentArticle({ ctx, comment }: { ctx: Context; comment: Comment }) {
  const agent = comment.authorKind === 'agent'
  const original = comment.id === ctx.itemId
  const report = comment.kind === 'report'
  const name = agent ? agentName(comment.authorLabel, comment.agent) : comment.authorLabel
  const said = [agent && 'agent', report && !original && 'from the preview'].filter(Boolean).join(', ')
  return (
    <article data-testid="comment" data-author-kind={comment.authorKind} className="flex gap-2.5">
      {agent ? <AgentMark /> : <Initial name={name} />}
      <div className="min-w-0 flex-1">
        <div className="flex min-h-7 flex-wrap items-center gap-x-2">
          <strong className="font-semibold wrap-anywhere">{name}</strong>
          <span className="text-small text-muted-foreground">
            {said && `${said}, `}
            <time dateTime={new Date(comment.createdAt).toISOString()}>{when(comment.createdAt)}</time>
          </span>
        </div>
        <Clamp cut={!ctx.fresh.has(comment.id)}>
          <div data-testid={original ? 'feedback-note' : report ? 'report-note' : undefined} className="md wrap-anywhere">
            {renderMarkdown(comment.body, refsOf(ctx, comment))}
          </div>
        </Clamp>
        {comment.question && comment.id !== ctx.asking && (
          <p data-testid="comment-question" className="mt-2.5 font-semibold wrap-anywhere">
            {comment.question}
          </p>
        )}
        {comment.reportUnavailable && <p className="mt-1 text-second text-muted-foreground">The captures of this report can’t be loaded.</p>}
        {comment.report?.legacy && <p className="mt-1 text-second text-muted-foreground">This report was sent by an older version and has no viewable captures.</p>}
      </div>
    </article>
  )
}

/** People have a round sign with their initial, agents a square one, so the two are never mixed up. */
function Initial({ name }: { name: string }) {
  return (
    <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-full border border-solid border-muted-foreground bg-card text-small font-semibold">
      {[...name][0]?.toUpperCase()}
    </span>
  )
}

/** Cuts a long message after about 12 lines, with a button for the rest. */
function Clamp({ cut, children }: { cut: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const [all, setAll] = useState(false)
  const [long, setLong] = useState(false)
  const clamped = cut && !all
  useEffect(() => {
    const el = box.current
    if (!el || !clamped) return
    // Also when the width changes, or a closed round is opened.
    const observer = new ResizeObserver(() => setLong(el.scrollHeight > el.clientHeight + 1))
    observer.observe(el)
    observer.observe(el.firstElementChild!)
    return () => observer.disconnect()
  }, [clamped])
  return (
    <>
      <div
        ref={box}
        data-testid="message-body"
        className={clamped ? 'max-h-[18em] overflow-clip' : undefined}
        // What the keyboard reaches below the cut has to be seen.
        onFocus={(e) => e.target.getBoundingClientRect().bottom > e.currentTarget.getBoundingClientRect().bottom && setAll(true)}
      >
        {children}
      </div>
      {clamped && long && (
        <button type="button" onClick={() => setAll(true)} data-testid="show-all" className="mt-1 min-h-control rounded-button font-medium underline underline-offset-2">
          Show all
        </button>
      )}
    </>
  )
}

// `[1]` in a report and `[img1]` in a comment become buttons when that picture exists.
function refsOf(ctx: Context, comment: Comment): Refs {
  if (comment.kind === 'report') {
    return {
      pattern: /\[(\d+)\]/g,
      render: (n) => {
        const capture = comment.report?.captures.find((c) => c.n === n)
        return capture ? <Ref label={`${n}`} name={`Open capture ${n}`} onClick={() => ctx.onOpen({ kind: 'capture', comment, capture })} /> : null
      },
    }
  }
  return {
    pattern: /\[img(\d+)\]/g,
    render: (n) => {
      const attachment = comment.attachments.find((a) => a.n === n)
      return attachment ? <Ref label={`image ${n}`} name={`Open image ${n}`} onClick={() => ctx.onOpen({ kind: 'image', comment, attachment })} /> : null
    },
  }
}

function Ref({ label, name, onClick }: { label: string; name: string; onClick: () => void }) {
  return (
    <button type="button" data-testid="note-ref" aria-label={name} onClick={onClick} className="-my-2 rounded-mark px-0.5 py-2 pointer-coarse:-my-2.5 pointer-coarse:py-2.5 font-semibold hover:bg-accent">
      [{label}]
    </button>
  )
}
