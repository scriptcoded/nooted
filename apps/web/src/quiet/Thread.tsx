import { useState, type ReactNode } from 'react'
import type { Round, Thread as ThreadData, ThreadEntry } from '@nooted/shared/rounds'
import { splitComment } from '@nooted/shared/comment'
import { splitNote } from '@nooted/shared/note'
import { requestTitle } from '@nooted/shared/request-status'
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
}

/** The rounds, newest first, then the request they came from. */
export function Thread({ projectId, itemId, thread, details }: { projectId: string; itemId: string; thread: ThreadData<Comment>; details: ReactNode }) {
  const [picture, setPicture] = useState<Picture | null>(null)
  const ctx: Context = { projectId, itemId, onOpen: setPicture }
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
  const summary = last?.kind === 'comment' ? requestTitle(last.comment.body.replace(/\[img\d+\]/g, '')) : 'No answer from the agent'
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
      <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-3">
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
  const at = when(e.at)
  const what = round ? `round ${round}` : 'the request'
  switch (e.to) {
    case 'approved':
      return `${e.by} approved ${what}${e.noPreview ? ' without a preview' : ''} at ${at}`
    case 'in_progress':
      if (e.from === 'new') return e.byKind === 'agent' ? `${e.by} started the work at ${at}` : `${e.by} pressed Start work at ${at}`
      if (e.from === 'approved')
        return e.byKind === 'agent'
          ? `The approval was withdrawn at ${at}, because the agent commented or changed the preview. It needs a new approval.`
          : `${e.by} withdrew the approval at ${at}`
      return `${e.by} reopened the request at ${at}`
    case 'done':
      return `${e.by} marked this Done at ${at}`
    case 'dismissed':
      return `${e.by} dismissed the request at ${at}`
    default:
      return `${e.by} set this back to New at ${at}`
  }
}

function CommentArticle({ ctx, comment }: { ctx: Context; comment: Comment }) {
  const agent = comment.authorKind === 'agent'
  const original = comment.id === ctx.itemId
  const report = comment.kind === 'report'
  return (
    <article data-testid="comment" data-author-kind={comment.authorKind}>
      <div className="flex items-center gap-2 text-second text-muted-foreground">
        {agent && <AgentMark />}
        <span className="min-w-0 wrap-anywhere">
          {agent ? (
            <>
              <strong className="font-semibold text-foreground">{comment.authorLabel}</strong>, agent
            </>
          ) : (
            comment.authorLabel
          )}
          {report && !original && ', from the preview'}, <time dateTime={new Date(comment.createdAt).toISOString()}>{when(comment.createdAt)}</time>
        </span>
      </div>
      <p data-testid={original ? 'feedback-note' : report ? 'report-note' : undefined} className="mt-0.5 whitespace-pre-wrap wrap-anywhere">
        {report ? <ReportText ctx={ctx} comment={comment} /> : <CommentText ctx={ctx} comment={comment} />}
      </p>
      {comment.reportUnavailable && <p className="mt-1 text-second text-muted-foreground">The captures of this report can’t be loaded.</p>}
      {comment.report?.legacy && <p className="mt-1 text-second text-muted-foreground">This report was sent by an older version and has no viewable captures.</p>}
    </article>
  )
}

// Text is only ever rendered as text. `[1]` and `[img1]` become buttons when that picture exists.
function ReportText({ ctx, comment }: { ctx: Context; comment: Comment }) {
  return splitNote(comment.body).map((part, i) => {
    if ('text' in part) return part.text
    const capture = comment.report?.captures.find((c) => c.n === part.ref)
    if (!capture) return `[${part.ref}]`
    return <Ref key={i} label={`${part.ref}`} name={`Open capture ${part.ref}`} onClick={() => ctx.onOpen({ kind: 'capture', comment, capture })} />
  })
}

function CommentText({ ctx, comment }: { ctx: Context; comment: Comment }) {
  return splitComment(comment.body, comment.attachments.length).map((part, i) => {
    if ('text' in part) return part.text
    const attachment = comment.attachments.find((a) => a.n === part.img)
    if (!attachment) return `[img${part.img}]`
    return <Ref key={i} label={`image ${part.img}`} name={`Open image ${part.img}`} onClick={() => ctx.onOpen({ kind: 'image', comment, attachment })} />
  })
}

function Ref({ label, name, onClick }: { label: string; name: string; onClick: () => void }) {
  return (
    <button type="button" data-testid="note-ref" aria-label={name} onClick={onClick} className="-my-2 rounded-mark px-0.5 py-2 pointer-coarse:-my-2.5 pointer-coarse:py-2.5 font-semibold hover:bg-accent">
      [{label}]
    </button>
  )
}
