import { Menu } from '@base-ui/react/menu'
import type { AgentStatus } from '@nooted/shared/status'
import { reopenTo, useRequestActions } from './actions.ts'
import { cx, ErrorLine, Icon, menuItem, menuPopup } from './ui.tsx'

interface Choice {
  to: AgentStatus
  label: string
  note: string
}

/**
 * What can be done to a request besides what its box offers. The status itself is not chosen: it follows from what
 * people press and what the agent does.
 */
function choices(status: string): Choice[] {
  if (status === 'done') return [{ to: reopenTo('done', []), label: 'Reopen', note: 'Back to In progress.' }]
  if (status === 'dismissed') return []
  return [
    ...(status === 'approved' ? [{ to: 'in_progress' as const, label: 'Withdraw approval', note: 'Nothing is merged until it is approved again.' }] : []),
    { to: 'done', label: 'Mark as done', note: 'Closes the request. Nothing is merged.' },
    { to: 'dismissed', label: 'Dismiss request', note: 'Stops the agent and the preview. You can reopen it later.' },
  ]
}

export function RequestMenu({ projectId, itemId, status }: { projectId: string; itemId: string; status: string }) {
  const { run, busy, error } = useRequestActions(projectId, itemId, () => undefined)
  const list = choices(status)
  if (list.length === 0) return null
  return (
    <div className="flex shrink-0 flex-col items-end">
      <Menu.Root modal={false}>
        <Menu.Trigger disabled={busy} aria-label="More about this request" data-testid="request-menu" className="-mt-1 -mr-2 flex size-control shrink-0 items-center justify-center rounded-full hover:bg-accent disabled:opacity-60">
          <Icon name="more" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={6} align="end" className="z-10">
            <Menu.Popup className={cx(menuPopup, 'w-[290px] max-w-[calc(100vw-16px)]')}>
              {list.map((c) => (
                <Menu.Item key={c.label} data-testid={`menu-${c.to}`} className={cx(menuItem, 'flex-col items-start! gap-0!')} onClick={() => run({ do: 'status', status: c.to })}>
                  <span className="block font-medium">{c.label}</span>
                  <span className="block text-small text-muted-foreground">{c.note}</span>
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {error && <ErrorLine>{error}</ErrorLine>}
    </div>
  )
}
