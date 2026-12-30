import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../api.ts'
import { toApiError } from '../queries.ts'
import { Button, ErrorLine } from './ui.tsx'

/** For a request of a project on OpenCode Go: an admin's way out when its model gets stuck. It can't be taken back. */
export function ContinueWithClaude({ projectId, itemId, claude }: { projectId: string; itemId: string; claude: 'offered' | 'on' | null }) {
  const queryClient = useQueryClient()
  const press = useMutation({
    mutationFn: async () => {
      const res = await api.projects[':id'].feedback[':itemId']['continue-with-claude'].$post({ param: { id: projectId, itemId } })
      if (!res.ok) throw await toApiError(res)
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['feedback', projectId] }),
  })
  if (!claude) return null
  if (claude === 'on') {
    return (
      <p data-testid="on-claude" className="px-4 text-small text-muted-foreground">
        This request continues with Claude.
      </p>
    )
  }
  return (
    <div className="flex flex-col gap-1 px-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button variant="quiet" blocked={press.isPending} onClick={() => press.mutate()} data-testid="continue-with-claude">
          Continue with Claude
        </Button>
        <span className="text-small text-muted-foreground">When the agent is stuck. A new session reads the thread again.</span>
      </div>
      {press.error && <ErrorLine>{press.error.message}</ErrorLine>}
    </div>
  )
}
