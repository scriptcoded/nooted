import { useState } from 'react'
import { Alert, Box, Button, Paper, Stack, TextField, Typography } from '@mui/material'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { splitComment } from '@nooted/shared/comment'
import { api } from '../api.ts'
import { toApiError } from '../queries.ts'
import { absoluteTime } from '../format.ts'

export const MAX_COMMENT_LENGTH = 4000

export interface ThreadComment {
  id: string
  authorKind: string
  authorLabel: string
  body: string
  createdAt: number
  attachments: { id: string; n: number; contentType: string }[]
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

export function CommentThread({ projectId, itemId, comments }: { projectId: string; itemId: string; comments: ThreadComment[] }) {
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
        return (
          <Paper
            key={c.id}
            variant="outlined"
            data-testid="comment"
            data-author-kind={c.authorKind}
            sx={{
              p: 2,
              borderLeft: 4,
              borderLeftColor: agent ? 'secondary.main' : 'divider',
              bgcolor: agent ? 'action.hover' : undefined,
            }}
          >
            <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', mb: 0.5, flexWrap: 'wrap' }}>
              <Typography variant="subtitle2" sx={{ color: agent ? 'secondary.main' : 'text.primary' }}>
                {c.authorLabel}
              </Typography>
              <Typography variant="caption" color="text.secondary">
                {absoluteTime(c.createdAt)}
              </Typography>
            </Stack>
            <CommentBody projectId={projectId} itemId={itemId} comment={c} />
          </Paper>
        )
      })}
    </Stack>
  )
}
