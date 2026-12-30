// What a person can do to a request, as one mutation: only one of them runs at a time, and all end with fresh data.
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { AgentStatus } from '@nooted/shared/status'
import { api } from '../api.ts'
import { ApiError, toApiError } from '../queries.ts'

export type Action =
  | { do: 'comment'; body: string }
  /** `answer` is sent as a comment first, so the agent has it when it begins. */
  | { do: 'start'; answer: string }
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

  const comment = async (body: string) => {
    const res = await item.comments.$post({ param, json: { body } })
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
          return comment(action.body)
        case 'status':
          return setStatus(action.status)
        case 'start':
          if (action.answer) await comment(action.answer)
          try {
            return await setStatus('in_progress')
          } catch (err) {
            throw action.answer ? new Error(`Your answer was sent, but the work didn’t start (${(err as Error).message}). Press Start work again.`) : err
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
