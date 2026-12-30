import { useMemo, type ReactNode } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { currentReply } from '@nooted/shared/agent-reply'
import { previewFact, requestStatus, requestTitle } from '@nooted/shared/request-status'
import { isFeedbackStatus, STATUS_LABELS } from '@nooted/shared/status'
import { splitRounds } from '@nooted/shared/rounds'
import { summarizeUserAgent } from '@nooted/shared/ua'
import { ApiError, feedbackItemQuery } from '../../../../../queries.ts'
import { absoluteTime, isHttpUrl, pageLabel } from '../../../../../format.ts'
import { Sidebar } from '../../../../../quiet/Sidebar.tsx'
import { RequestMenu } from '../../../../../quiet/RequestMenu.tsx'
import { ANSWERABLE, StatusBox } from '../../../../../quiet/StatusBox.tsx'
import { Thread } from '../../../../../quiet/Thread.tsx'
import type { Comment } from '../../../../../quiet/types.ts'
import { AlertSign, Icon } from '../../../../../quiet/ui.tsx'
import { useNow } from '../../../../../quiet/useNow.ts'

export const Route = createFileRoute('/_quiet/projects/$projectId/feedback/$itemId')({
  component: RequestPage,
})

function RequestPage() {
  const { projectId, itemId } = Route.useParams()
  return (
    <div className="flex min-h-dvh max-[760px]:flex-col">
      <Sidebar projectId={projectId} itemId={itemId} />
      <main className="mx-auto box-border flex w-full max-w-[760px] min-w-0 flex-1 flex-col gap-[18px] px-[clamp(16px,4vw,40px)] pt-11 max-[760px]:pt-4 pb-[72px]">
        {/* The key gives every request its own unsent text and opened parts. */}
        <Request key={itemId} projectId={projectId} itemId={itemId} />
      </main>
    </div>
  )
}

function Request({ projectId, itemId }: { projectId: string; itemId: string }) {
  const item = useQuery(feedbackItemQuery(projectId, itemId))
  const now = useNow(1000)
  const data = item.data
  const comments = data?.comments as unknown as Comment[] | undefined
  const thread = useMemo(() => splitRounds(comments ?? [], data?.history ?? []), [comments, data?.history])

  if (item.isPending) return <Loading />
  // A failed refresh keeps showing what is already here.
  if (!data) {
    const missing = item.error instanceof ApiError && item.error.status === 404
    return (
      <Message title={missing ? 'Request not found' : 'The request couldn’t be loaded'}>
        {missing ? 'It may have been removed, or you may not have access to its project.' : item.error?.message}
        <Link to="/projects/$projectId" params={{ projectId }} className="mt-3 block underline underline-offset-2">
          All requests
        </Link>
      </Message>
    )
  }

  const round = thread.rounds.at(-1)?.n ?? null
  // An approval that ended without a release (a conflict, a failed test), with nothing written since.
  const bounced = data.history.findLast((h) => h.from === 'approved' && h.to === 'in_progress' && h.byKind === 'agent')
  const releaseFailed = !!bounced && !comments!.some((c) => c.authorKind !== 'agent' && c.createdAt > bounced.at)
  const reply = data.status === 'new' || data.status === 'in_progress' ? currentReply(comments!, data.history) : null
  const view = requestStatus({ ...data, deployment: data.deployment ?? undefined, round, now, releaseFailed, reply, merged: data.history.findLast((h) => h.to === 'done')?.from === 'approved' })
  const facts = [previewFact(data), data.status === 'new' ? 'Nothing changed yet' : null].filter((f) => f !== null)
  const openable = ['new', 'in_progress', 'approved'].includes(data.status) && isHttps(data.previewUrl) && (data.previewStatus === 'ready' || data.previewStatus === null)

  return (
    <>
      <header className="flex flex-col gap-1.5">
        <div className="flex items-start justify-between gap-3">
          <h1 className="min-w-0 text-title leading-[1.2] font-medium tracking-[-0.022em] text-balance wrap-anywhere">{data.title ?? requestTitle(data.note)}</h1>
          <RequestMenu projectId={projectId} itemId={itemId} status={data.status} claude={data.claude} />
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-0.5 text-second text-muted-foreground" data-testid="facts">
          <span>From {data.reporter.name || data.reporter.email}</span>
          <span data-testid="status-label">{isFeedbackStatus(data.status) ? STATUS_LABELS[data.status] : data.status}</span>
          {facts.map((f) => (
            <span key={f}>{f}</span>
          ))}
        </div>
      </header>
      {item.isError && <p role="status" className="text-second text-muted-foreground">nooted isn’t answering, so this may be out of date.</p>}
      <StatusBox
        projectId={projectId}
        itemId={itemId}
        view={view}
        round={round}
        reply={reply}
        history={data.history}
        canOpenPreview={openable}
      />
      {data.claude === 'on' && (
        <p data-testid="on-claude" className="px-4 text-small text-muted-foreground">
          This request continues with Claude.
        </p>
      )}
      {/* While the box asks the question, its message leaves it out. */}
      <Thread projectId={projectId} itemId={itemId} thread={thread} asking={ANSWERABLE.includes(view.kind) && reply?.question ? reply.askedIn : null} details={<Details data={data} original={comments!.find((c) => c.id === itemId)} />} />
    </>
  )
}

function isHttps(url: string | null): boolean {
  return url !== null && URL.canParse(url) && new URL(url).protocol === 'https:'
}

interface DetailsData {
  url: string
  createdAt: number
  capturedAt: number | null
  release: string | null
  previewUrl: string | null
  reporter: { name: string; email: string }
}

/** What is seldom needed: page, device, release and the plain preview address. */
function Details({ data, original }: { data: DetailsData; original: Comment | undefined }) {
  const device = original?.report?.device
  return (
    <details data-testid="feedback-meta" className="group mt-[22px] border-t border-solid border-border text-second">
      <summary className="flex min-h-12 items-center justify-between gap-3">
        Report details
        <Icon name="chevron" className="-rotate-90 group-open:rotate-0" />
      </summary>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 pb-5 [&_dd]:wrap-anywhere [&_dt]:text-muted-foreground">
        <dt>From</dt>
        <dd>{data.reporter.name ? `${data.reporter.name}, ${data.reporter.email}` : data.reporter.email}</dd>
        <dt>Page</dt>
        <dd>{isHttpUrl(data.url) ? <Out href={data.url}>{pageLabel(data.url)}</Out> : pageLabel(data.url)}</dd>
        <dt>Sent</dt>
        <dd>{absoluteTime(data.createdAt)}</dd>
        {data.capturedAt !== null && (
          <>
            <dt>Written</dt>
            <dd>{absoluteTime(data.capturedAt)}</dd>
          </>
        )}
        {device && (
          <>
            <dt>Device</dt>
            <dd title={device.userAgent}>
              {summarizeUserAgent(device.userAgent)}, {device.viewport.width}×{device.viewport.height} @{device.viewport.devicePixelRatio}x
            </dd>
          </>
        )}
        {data.release && (
          <>
            <dt>Release</dt>
            <dd className="font-mono text-small">{data.release}</dd>
          </>
        )}
        {data.previewUrl && (
          <>
            <dt>Preview</dt>
            {/* Only an https address becomes a link; it opens the preview without the way to report on it. */}
            <dd>{isHttps(data.previewUrl) ? <Out href={data.previewUrl}>{pageLabel(data.previewUrl)}</Out> : data.previewUrl}</dd>
          </>
        )}
      </dl>
    </details>
  )
}

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
      {children}
      <Icon name="external" size={14} className="ml-1 inline align-[-1px]" />
    </a>
  )
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-2.5">
      <AlertSign className="mt-0.5" />
      <div className="min-w-0 wrap-anywhere">
        <h1 className="text-status font-semibold">{title}</h1>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </div>
  )
}

function Loading() {
  return (
    <div role="status" aria-label="Loading the request" data-testid="detail-skeleton" className="flex flex-col gap-[18px] motion-safe:animate-pulse">
      <div className="h-7 w-3/4 rounded-row bg-card" />
      <div className="h-40 rounded-box bg-card" />
      <div className="h-36 rounded-option bg-card" />
    </div>
  )
}
