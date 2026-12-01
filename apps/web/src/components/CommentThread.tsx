import { useState, type ComponentProps } from 'react'
import { Alert, Box, Button, Chip, Link, Paper, Stack, TextField, Typography } from '@mui/material'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { splitComment } from '@nooted/shared/comment'
import { api } from '../api.ts'
import { toApiError } from '../queries.ts'
import { absoluteTime, isHttpUrl, pageLabel } from '../format.ts'
import { CaptureCard } from './CaptureCard.tsx'
import { NoteText } from './NoteText.tsx'

export const MAX_COMMENT_LENGTH = 4000

export interface ThreadComment {
  id: string
  authorKind: string
  authorLabel: string
  body: string
  createdAt: number
  attachments: { id: string; n: number; contentType: string }[]
  kind?: string
  report?: ThreadReport | null
  reportUnavailable?: boolean
}

export interface ThreadReport {
  url: string
  capturedAt?: string | number
  release: string | null
  device?: { userAgent: string; viewport: { width: number; height: number; devicePixelRatio: number } } | null
  legacy?: boolean
  captures: ComponentProps<typeof CaptureCard>['capture'][]
}

/** The `highlighted` key for a capture: capture numbers are per comment. */
export const captureKey = (commentId: string, n: number) => `${commentId}:${n}`

/** DOM id of the original request's card, and the `highlighted` key that outlines it. */
export const ORIGINAL_DOM_ID = 'original-request'
export const originalKey = (itemId: string) => `${itemId}:card`

// A report comment: its note with `[n]` refs scoped to its own captures, page, release and capture cards.
function ReportBody({
  projectId,
  itemId,
  comment,
  highlighted,
  onJump,
  onCopy,
}: {
  projectId: string
  itemId: string
  comment: ThreadComment
  highlighted: string | null
  onJump: (n: number, commentId?: string) => void
  onCopy: (selector: string) => void
}) {
  const report = comment.report
  const captures = report?.captures ?? []
  const original = comment.id === itemId
  return (
    <Stack spacing={1.5}>
      <Typography variant="body2" data-testid={original ? 'feedback-note' : 'report-note'} sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        <NoteText note={comment.body} scope={comment.id} onRef={onJump} available={captures.map((c) => c.n)} />
      </Typography>
      {report && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
          {isHttpUrl(report.url) ? (
            <Link href={report.url} target="_blank" rel="noopener noreferrer" variant="caption">
              {pageLabel(report.url)}
            </Link>
          ) : (
            pageLabel(report.url)
          )}
          {report.release && (
            <Box component="span" sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
              {' · '}
              {report.release}
            </Box>
          )}
        </Typography>
      )}
      {comment.reportUnavailable && (
        <Typography variant="body2" color="text.secondary">
          {original ? 'The captures and details of the original report are unavailable.' : 'The captures of this report are unavailable.'}
        </Typography>
      )}
      {report?.legacy && (
        <Typography variant="body2" color="text.secondary">
          This report was sent by an older SDK and has no viewable captures.
        </Typography>
      )}
      {captures.map((c) => (
        <CaptureCard
          key={c.n}
          projectId={projectId}
          itemId={itemId}
          commentId={comment.id}
          capture={c}
          highlighted={highlighted === captureKey(comment.id, c.n)}
          onCopy={onCopy}
        />
      ))}
    </Stack>
  )
}

// The body is rendered as React text children only (never as HTML), with `[imgN]` swapped for the Nth attachment.
function CommentBody({ projectId, itemId, comment }: { projectId: string; itemId: string; comment: ThreadComment }) {
  return (
    <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
      {splitComment(comment.body, comment.attachments.length).map((part, i) => {
        if ('text' in part) return part.text
        const att = comment.attachments.find((a) => a.n === part.img)
        if (!att) return `[img${part.img}]`
        return (
          <Box
            key={i}
            component="img"
            src={`/api/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(itemId)}/attachments/${encodeURIComponent(att.id)}`}
            alt={`Attachment ${part.img}`}
            loading="lazy"
            sx={{ display: 'block', maxWidth: '100%', my: 1, borderRadius: 1 }}
          />
        )
      })}
    </Typography>
  )
}

export function CommentThread({
  projectId,
  itemId,
  comments,
  highlighted,
  onJump,
  onCopy,
}: {
  projectId: string
  itemId: string
  comments: ThreadComment[]
  highlighted: string | null
  onJump: (n: number, commentId?: string) => void
  onCopy: (selector: string) => void
}) {
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)

  const post = useMutation({
    mutationFn: async (body: string) => {
      const res = await api.projects[':id'].feedback[':itemId'].comments.$post({ param: { id: projectId, itemId }, json: { body } })
      if (!res.ok) throw await toApiError(res)
    },
    onSuccess: async () => {
      setDraft('')
      setError(null)
      await queryClient.invalidateQueries({ queryKey: ['feedback', projectId, itemId] })
    },
    onError: (err) => setError(err.message),
  })

  const trimmed = draft.trim()
  const tooLong = draft.length > MAX_COMMENT_LENGTH
  const canSubmit = trimmed !== '' && !tooLong && !post.isPending

  return (
    <Stack spacing={2} component="section" aria-label="Comments" data-testid="comment-thread">
      <Stack
        component="form"
        spacing={1}
        onSubmit={(e) => {
          e.preventDefault()
          if (canSubmit) post.mutate(trimmed)
        }}
      >
        {error && <Alert severity="error">{error}</Alert>}
        <TextField
          multiline
          minRows={3}
          placeholder="Add a comment"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            // Ctrl+Enter (Cmd+Enter on a Mac) sends, like the button. Ignored while an IME is composing text.
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault()
              if (canSubmit) post.mutate(trimmed)
            }
          }}
          error={tooLong}
          helperText={`${draft.length} / ${MAX_COMMENT_LENGTH} · Ctrl+Enter to send`}
          slotProps={{ htmlInput: { 'aria-label': 'Comment', 'data-testid': 'comment-input' } }}
        />
        <Button type="submit" variant="contained" disabled={!canSubmit} data-testid="comment-submit" sx={{ alignSelf: 'flex-end' }}>
          Comment
        </Button>
      </Stack>
      <Typography variant="overline" color="text.secondary" sx={{ lineHeight: 1 }}>
        {comments.length === 1 ? '1 comment' : `${comments.length} comments`}
      </Typography>
      {/* The server sends oldest first; the thread shows newest first, under the composer. */}
      {[...comments].reverse().map((c) => {
        const agent = c.authorKind === 'agent'
        const original = c.id === itemId
        return (
          <Paper
            key={c.id}
            id={original ? ORIGINAL_DOM_ID : undefined}
            variant="outlined"
            data-testid="comment"
            data-author-kind={c.authorKind}
            sx={{
              p: 2,
              borderLeft: 4,
              borderLeftColor: agent ? 'secondary.main' : 'divider',
              bgcolor: agent ? 'action.hover' : undefined,
              scrollMarginTop: 16,
              transition: 'outline-color 200ms',
              outline: '2px solid',
              outlineColor: original && highlighted === originalKey(itemId) ? 'primary.main' : 'transparent',
            }}
          >
            <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', mb: 0.5, flexWrap: 'wrap' }}>
              <Typography variant="subtitle2" sx={{ color: agent ? 'secondary.main' : 'text.primary' }}>
                {c.authorLabel}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {absoluteTime(c.createdAt)}
              </Typography>
              {c.kind === 'report' && <Chip label={original ? 'Original request' : 'Report'} size="small" variant="outlined" sx={{ height: 20, fontSize: '0.7rem' }} />}
            </Stack>
            {c.kind === 'report' ? (
              <ReportBody projectId={projectId} itemId={itemId} comment={c} highlighted={highlighted} onJump={onJump} onCopy={onCopy} />
            ) : (
              <CommentBody projectId={projectId} itemId={itemId} comment={c} />
            )}
          </Paper>
        )
      })}
    </Stack>
  )
}
