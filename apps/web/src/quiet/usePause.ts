import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../api.ts'
import { meQuery, pauseQuery, toApiError } from '../queries.ts'

/** The pause of agent work. `toggle` is there for admins only, once it is known which way it goes. */
export function usePause() {
  const queryClient = useQueryClient()
  const isAdmin = useQuery(meQuery).data?.isAdmin === true
  const data = useQuery(pauseQuery).data
  const set = useMutation({
    mutationFn: async (paused: boolean) => {
      const res = await api.agent.$put({ json: { paused } })
      if (!res.ok) throw await toApiError(res)
      return res.json()
    },
    onSuccess: (next) => queryClient.setQueryData(pauseQuery.queryKey, next),
  })
  const paused = data?.paused ?? null
  return {
    paused,
    toggle: isAdmin && data ? () => set.mutate(!paused) : null,
    label: paused ? 'Resume agent work' : 'Pause agent work',
    busy: set.isPending,
    error: set.error?.message ?? null,
  }
}
