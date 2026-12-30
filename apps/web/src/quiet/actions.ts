// What a person can do to a request, as one mutation: only one of them runs at a time, and all end with fresh data.
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AgentStatus } from '@nooted/shared/status'
import { api } from '../api.ts'
import { ApiError, toApiError } from '../queries.ts'

export type Action =
  | { do: 'comment'; body: string; images?: File[] }
  /** `answer` and `images` are sent as a comment first, so the agent has them when it begins. */
  | { do: 'start'; answer: string; images?: File[] }
  | { do: 'approve' }
  /** Admins: start the held step despite the usage limits. */
  | { do: 'run_anyway' }
  | { do: 'status'; status: AgentStatus }

/** Where reopening puts a request: where it was when it was dismissed. An approval isn't restored. */
export function reopenTo(status: string, history: readonly { from: string; to: string }[]): AgentStatus {
  if (status === 'done') return 'in_progress'
  const from = history.findLast((h) => h.to === 'dismissed')?.from
  return from === undefined || from === 'new' ? 'new' : 'in_progress'
}

export function useRequestActions(projectId: string, itemId: string, onCommentSent: () => void) {
  const queryClient = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const param = { id: projectId, itemId }
  const item = api.projects[':id'].feedback[':itemId']

  /** Raw bytes, which the typed client has no way to send. */
  const upload = async (image: File) => {
    const url = `/api/projects/${encodeURIComponent(projectId)}/feedback/${encodeURIComponent(itemId)}/attachments`
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': image.type }, body: image })
    if (!res.ok) throw await toApiError(res)
    return ((await res.json()) as { id: string }).id
  }
  /** Without text, the comment is the references to its images. */
  const comment = async (body: string, images: File[] = []) => {
    const attachmentIds: string[] = []
    for (const image of images) attachmentIds.push(await upload(image))
    const res = await item.comments.$post({ param, json: { body: body || images.map((_, i) => `[img${i + 1}]`).join(' '), attachmentIds } })
    if (!res.ok) throw await toApiError(res)
    onCommentSent()
  }
  const setStatus = async (status: AgentStatus) => {
    const res = await item.$patch({ param, json: { status } })
    if (!res.ok) throw await toApiError(res)
  }

  const mutation = useMutation({
    mutationFn: async (action: Action) => {
      switch (action.do) {
        case 'comment':
          return comment(action.body, action.images)
        case 'status':
          return setStatus(action.status)
        case 'start':
          const sends = action.answer !== '' || !!action.images?.length
          if (sends) await comment(action.answer, action.images)
          try {
            return await setStatus('in_progress')
          } catch (err) {
            throw sends ? new Error(`Your answer was sent, but the work didn’t start (${(err as Error).message}). Press Start work again.`) : err
          }
        case 'run_anyway': {
          const res = await item['run-anyway'].$post({ param })
          if (!res.ok) throw await toApiError(res)
          return
        }
        case 'approve': {
          const res = await item.approve.$post({ param })
          if (!res.ok) throw await toApiError(res)
        }
      }
    },
    onMutate: () => setError(null),
    // 409: the status changed under us. The fresh state says more than an error would.
    onError: (err) => setError(err instanceof ApiError && err.status === 409 ? null : err.message),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['feedback', projectId] }),
  })
  return { run: mutation.mutate, busy: mutation.isPending, error }
}
