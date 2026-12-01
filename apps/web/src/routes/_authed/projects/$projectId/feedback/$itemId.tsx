import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Box, Button, CircularProgress, Link, Paper, Skeleton, Snackbar, Stack, Tooltip, Typography } from '@mui/material'
import ArrowBackIcon from '@mui/icons-material/ArrowBack'
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward'
import OpenInNewIcon from '@mui/icons-material/OpenInNew'
import { api } from '../../../../../api.ts'
import { ApiError, feedbackItemQuery, toApiError } from '../../../../../queries.ts'
import { absoluteTime, clockTime, isHttpUrl, pageLabel, relativeTime } from '../../../../../format.ts'
import { summarizeUserAgent } from '@nooted/shared/ua'
import { StatusSelect } from '../../../../../components/StatusSelect.tsx'
import { MuiRouterLink, NoteText } from '../../../../../components/NoteText.tsx'
import { ActivityBanner } from '../../../../../components/ActivityBanner.tsx'
import { isWorkingState } from '@nooted/shared/activity'
import { CommentThread, ORIGINAL_DOM_ID, captureKey, originalKey, type ThreadComment } from '../../../../../components/CommentThread.tsx'
import { captureDomId } from '../../../../../components/CaptureCard.tsx'

export const Route = createFileRoute('/_authed/projects/$projectId/feedback/$itemId')({
  component: FeedbackItemPage,
})

function FeedbackItemPage() {
  const { projectId, itemId } = Route.useParams()
  const item = useQuery(feedbackItemQuery(projectId, itemId))
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const jumpTo = useCallback((n: number, commentId?: string) => {
    if (!commentId) return
    document.getElementById(captureDomId(commentId, n))?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    setHighlighted(captureKey(commentId, n))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setHighlighted(null), 1200)
  }, [])

  const jumpToOriginal = useCallback(() => {
    document.getElementById(ORIGINAL_DOM_ID)?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    setHighlighted(originalKey(itemId))
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setHighlighted(null), 1200)
  }, [itemId])

  const copy = useCallback((selector: string) => {
    void navigator.clipboard?.writeText(selector).then(() => setCopied(true), () => undefined)
  }, [])

  const back = (
    <MuiRouterLink
      to="/projects/$projectId"
      params={{ projectId }}
      underline="hover"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, mb: 2, fontSize: '0.875rem' }}
    >
      <ArrowBackIcon sx={{ fontSize: 18 }} /> All feedback
    </MuiRouterLink>
  )

  let body: ReactNode
  if (item.isPending) {
    body = <DetailSkeleton />
  } else if (item.isError) {
    body =
      item.error instanceof ApiError && item.error.status === 404 ? (
        <Alert severity="warning">Feedback not found</Alert>
      ) : (
        <Alert severity="error">{item.error.message}</Alert>
      )
  } else {
    const data = item.data
    // The JSON-typed client output is looser than the documented shape (device is a generic JSON value).
    const comments = data.comments as unknown as ThreadComment[]
    const original = comments.find((c) => c.id === itemId)
    const report = original?.kind === 'report' ? original.report : null
    const device = report?.device ?? null
    body = (
      <Box
        sx={{
          display: 'grid',
          gap: 3,
          alignItems: 'start',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 2fr) minmax(0, 1fr)' },
          // The two columns start at 900 px, as in the design.
          '@media (min-width:900px)': { gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)' },
          '@media (max-width:899.95px)': { gridTemplateColumns: 'minmax(0, 1fr)' },
        }}
      >
        <Stack spacing={3} sx={{ minWidth: 0 }}>
          <ActivityBanner activity={data.activity} />
          {comments.length > 1 && (
            <Box>
              <Button size="small" startIcon={<ArrowDownwardIcon />} onClick={jumpToOriginal} data-testid="jump-to-original">
                Jump to original request
              </Button>
            </Box>
          )}
          <CommentThread projectId={projectId} itemId={itemId} comments={comments} highlighted={highlighted} onJump={jumpTo} onCopy={copy} />
        </Stack>
        <Paper variant="outlined" component="aside" data-testid="feedback-meta" sx={{ p: 2.5, position: { md: 'sticky' }, top: { md: 16 }, order: { xs: -1, md: 0 } }}>
          <Stack spacing={2}>
            <Field label="Status">
              <StatusSelect projectId={projectId} itemId={itemId} status={data.status} />
            </Field>
            {/* One primary action for the stage: start the work while New, approve once it is in progress. */}
            {data.status === 'new' && <StartWorkButton projectId={projectId} itemId={itemId} />}
            {data.status === 'in_progress' && (
              <ApproveButton projectId={projectId} itemId={itemId} agentWorking={isAgentBusy(data.activity)} />
            )}
            {data.approval && (
              <Typography variant="body2" data-testid="approval-line">
                Approved by {data.approval.by} on {absoluteTime(data.approval.at)}
              </Typography>
            )}
            {data.previewUrl && (
              <PreviewArea
                projectId={projectId}
                itemId={itemId}
                url={data.previewUrl}
                status={data.previewStatus}
                requestStatus={data.status}
              />
            )}
            <Field label="Reporter">
              <Typography variant="body2">{data.reporter.name || data.reporter.email}</Typography>
              {data.reporter.name && (
                <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: 'anywhere' }}>
                  {data.reporter.email}
                </Typography>
              )}
            </Field>
            <Field label="Page">
              {isHttpUrl(data.url) ? (
                <Link
                  href={data.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  variant="body2"
                  sx={{ overflowWrap: 'anywhere', display: 'inline-flex', alignItems: 'baseline', gap: 0.5 }}
                >
                  {pageLabel(data.url)}
                  <OpenInNewIcon sx={{ fontSize: 14, alignSelf: 'center' }} />
                </Link>
              ) : (
                <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>
                  {pageLabel(data.url)}
                </Typography>
              )}
            </Field>
            <Field label="Reported">
              <Tooltip title={relativeTime(data.createdAt)} placement="bottom-start">
                <Typography variant="body2" component="span" sx={{ width: 'fit-content' }}>
                  {absoluteTime(data.createdAt)}
                </Typography>
              </Tooltip>
            </Field>
            {data.capturedAt != null && (
              <Field label="Captured">
                <Tooltip title={relativeTime(data.capturedAt)} placement="bottom-start">
                  <Typography variant="body2" component="span" sx={{ width: 'fit-content' }}>
                    {absoluteTime(data.capturedAt)}
                  </Typography>
                </Tooltip>
              </Field>
            )}
            {device && (
              <Field label="Device">
                <Tooltip title={device.userAgent} placement="bottom-start">
                  <Typography variant="body2" component="span" sx={{ width: 'fit-content' }}>
                    {summarizeUserAgent(device.userAgent)}
                  </Typography>
                </Tooltip>
                <Typography variant="caption" color="text.secondary">
                  {device.viewport.width}×{device.viewport.height} @{device.viewport.devicePixelRatio}x
                </Typography>
              </Field>
            )}
            {data.release && (
              <Field label="Release">
                <Typography variant="body2" sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', overflowWrap: 'anywhere' }}>
                  {data.release}
                </Typography>
              </Field>
            )}
          </Stack>
        </Paper>
      </Box>
    )
  }

  return (
    <>
      {back}
      {body}
      <Snackbar
        open={copied}
        autoHideDuration={2000}
        onClose={() => setCopied(false)}
        message="Selector copied"
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </>
  )
}

/** True while a live (not stale) runner report says the agent is working or the request is queued. */
function isAgentBusy(activity: { state: string; stale: boolean } | null): boolean {
  if (!activity || activity.stale) return false
  return activity.state === 'queued' || isWorkingState(activity.state)
}

function StartWorkButton({ projectId, itemId }: { projectId: string; itemId: string }) {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const start = useMutation({
    mutationFn: async () => {
      const res = await api.projects[':id'].feedback[':itemId'].$patch({ param: { id: projectId, itemId }, json: { status: 'in_progress' } })
      if (!res.ok) throw await toApiError(res)
    },
    onSuccess: () => setError(null),
    onError: (err) => setError(err.message),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ['feedback', projectId, itemId] }),
        queryClient.invalidateQueries({ queryKey: ['feedback', projectId], exact: true }),
      ]),
  })
  return (
    <Box>
      <Button variant="contained" color="primary" fullWidth disabled={start.isPending} onClick={() => start.mutate()} data-testid="start-work-button">
        Start work
      </Button>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
        Sets this request to In progress, which tells a connected agent to start making the change.
      </Typography>
      {error && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {error}
        </Alert>
      )}
    </Box>
  )
}

function ApproveButton({ projectId, itemId, agentWorking }: { projectId: string; itemId: string; agentWorking: boolean }) {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const refetch = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ['feedback', projectId, itemId] }),
      queryClient.invalidateQueries({ queryKey: ['feedback', projectId], exact: true }),
    ])
  const approve = useMutation({
    mutationFn: async () => {
      const res = await api.projects[':id'].feedback[':itemId'].approve.$post({ param: { id: projectId, itemId } })
      if (!res.ok) throw await toApiError(res)
    },
    onSuccess: () => {
      setError(null)
      return refetch()
    },
    onError: async (err) => {
      // 409: the status changed under us; show the fresh state instead of an error.
      if (err instanceof ApiError && err.status === 409) await refetch()
      else setError(err.message)
    },
  })
  return (
    <Box>
      <Tooltip title={agentWorking ? 'The agent is still working. You can approve once it has finished and asked for your review.' : ''}>
        <span>
          <Button
            variant="contained"
            color="secondary"
            fullWidth
            disabled={approve.isPending || agentWorking}
            onClick={() => approve.mutate()}
            data-testid="approve-button"
          >
            Approve
          </Button>
        </span>
      </Tooltip>
      {error && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {error}
        </Alert>
      )}
    </Box>
  )
}

// The preview field: the feedback button when all is well, the plain link whenever something is not.
function PreviewArea({
  projectId,
  itemId,
  url,
  status,
  requestStatus,
}: {
  projectId: string
  itemId: string
  url: string
  status: 'connecting' | 'ready' | 'unreachable' | null
  requestStatus: string
}) {
  const [failed, setFailed] = useState(false)
  const offered = isHttpsUrl(url) && ['new', 'in_progress', 'approved'].includes(requestStatus)
  const showLink = !offered || status !== 'ready' || failed
  let why: string | null = null
  if (failed) why = 'The feedback link could not be created; this opens the preview without feedback.'
  else if (offered && status === 'connecting') why = 'The preview is still connecting.'
  else if (offered && status === 'unreachable') why = 'The preview is not responding.'
  else if (offered && status !== 'ready') why = 'The preview address could not be checked.'
  return (
    <>
      <Field label="Preview">
        {showLink && <PreviewLink url={url} />}
        <PreviewStatusLine status={status} />
        {showLink && why && (
          <Typography variant="caption" color="text.secondary" data-testid="preview-why">
            {why}
          </Typography>
        )}
      </Field>
      {offered && <OpenPreviewButton projectId={projectId} itemId={itemId} connecting={status === 'connecting'} onFailedChange={setFailed} />}
    </>
  )
}

function isHttpsUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:'
  } catch {
    return false
  }
}

const PREVIEW_ERRORS: Record<string, string> = {
  no_preview: 'This request has no https preview yet.',
  request_finished: 'This request is finished.',
  preview_connecting: 'Waiting for the preview to connect.',
}

function PreviewStatusLine({ status }: { status: 'connecting' | 'ready' | 'unreachable' | null }) {
  if (!status) return null
  if (status === 'connecting') {
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }} data-testid="preview-status">
        <CircularProgress size={12} />
        <Typography variant="caption" color="text.secondary">
          Connecting… (the link works once the tunnel is up)
        </Typography>
      </Stack>
    )
  }
  return (
    <Typography variant="caption" color={status === 'ready' ? 'success.main' : 'warning.main'} data-testid="preview-status">
      {status === 'ready' ? 'Ready' : 'Not responding'}
    </Typography>
  )
}

// Opens the preview signed in as the viewer, so reports sent there land on this request.
function OpenPreviewButton({
  projectId,
  itemId,
  connecting,
  onFailedChange,
}: {
  projectId: string
  itemId: string
  connecting: boolean
  onFailedChange: (failed: boolean) => void
}) {
  const [error, setError] = useState<string | null>(null)
  const [fallback, setFallback] = useState<string | null>(null)
  const [expiresAt, setExpiresAt] = useState<number | null>(null)
  const open = useMutation({
    mutationFn: async (w: Window | null) => {
      const res = await api.projects[':id'].feedback[':itemId']['preview-token'].$post({ param: { id: projectId, itemId } })
      if (!res.ok) throw await toApiError(res)
      return res.json()
    },
    onSuccess: ({ url, expiresAt: exp }, w) => {
      onFailedChange(false)
      setExpiresAt(exp)
      if (w) {
        w.opener = null
        w.location.href = url
      } else {
        setFallback(url)
      }
    },
    onError: (err, w) => {
      w?.close()
      onFailedChange(true)
      setError(PREVIEW_ERRORS[err.message] ?? err.message)
    },
  })
  const click = () => {
    setError(null)
    setFallback(null)
    // Open the tab synchronously so pop-up blockers allow it; navigate once the link is ready.
    const w = window.open('about:blank', '_blank')
    open.mutate(w)
  }
  return (
    <Box>
      <Button variant="outlined" fullWidth disabled={open.isPending || connecting} onClick={click} startIcon={<OpenInNewIcon />} data-testid="open-preview-feedback-button">
        Open preview and leave feedback
      </Button>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
        {connecting
          ? 'Waiting for the preview to connect.'
          : 'Opens the preview signed in as you for 4 hours. Reports you send there are added to this request.'}
      </Typography>
      {expiresAt != null && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          Link valid until {clockTime(expiresAt)}
        </Typography>
      )}
      {fallback && (
        <Alert severity="info" sx={{ mt: 1 }}>
          Your browser blocked the new tab. Open the preview with feedback:{' '}
          <Link href={fallback} target="_blank" rel="noopener noreferrer">
            Open preview
          </Link>
        </Alert>
      )}
      {error && (
        <Alert severity="error" sx={{ mt: 1 }}>
          {error}
        </Alert>
      )}
    </Box>
  )
}

// Only an https URL becomes a link; anything else is shown as plain text.
function PreviewLink({ url }: { url: string }) {
  let host = url
  let https = false
  try {
    const u = new URL(url)
    host = u.host
    https = u.protocol === 'https:'
  } catch {
    // Unparseable: show as given.
  }
  if (!https) return <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{host}</Typography>
  return (
    <Link
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      variant="body2"
      data-testid="preview-link"
      sx={{ overflowWrap: 'anywhere', display: 'inline-flex', alignItems: 'baseline', gap: 0.5 }}
    >
      {host}
      <OpenInNewIcon sx={{ fontSize: 14, alignSelf: 'center' }} />
    </Link>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0 }}>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1.6, letterSpacing: '0.06em' }}>
        {label}
      </Typography>
      {children}
    </Box>
  )
}

function DetailSkeleton() {
  return (
    <Box
      data-testid="detail-skeleton"
      sx={{ display: 'grid', gap: 3, gridTemplateColumns: { xs: '1fr', md: '2fr 1fr' }, '@media (max-width:899.95px)': { gridTemplateColumns: '1fr' } }}
    >
      <Stack spacing={3}>
        <Skeleton variant="rounded" height={96} />
        <Skeleton variant="rounded" height={192} />
      </Stack>
      <Skeleton variant="rounded" height={320} />
    </Box>
  )
}
