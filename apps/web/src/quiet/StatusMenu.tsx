import { Menu } from '@base-ui/react/menu'
import { AGENT_STATUSES, isFeedbackStatus, STATUS_LABELS } from '@nooted/shared/status'
import { useRequestActions } from './actions.ts'
import { cx, ErrorLine, Icon, menuItem, menuPopup } from './ui.tsx'

/** The request's status, and the way to change it by hand. Approved can only be reached with Approve. */
export function StatusMenu({ projectId, itemId, status }: { projectId: string; itemId: string; status: string }) {
  const { run, busy, error } = useRequestActions(projectId, itemId, () => undefined)
  const label = isFeedbackStatus(status) ? STATUS_LABELS[status] : status
  return (
    <>
      <Menu.Root modal={false}>
        <Menu.Trigger disabled={busy} data-testid="status-select" className="relative flex items-center gap-1 rounded-mark after:absolute after:-inset-x-2 after:-inset-y-[11px] hover:text-foreground">
          <span className="sr-only">Status: </span>
          {label}
          <Icon name="chevron" size={14} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner sideOffset={8} align="start" className="z-10">
            <Menu.Popup className={cx(menuPopup, 'w-[200px]')}>
              {AGENT_STATUSES.map((s) => (
                <Menu.Item key={s} data-testid={`status-option-${s}`} className={menuItem} onClick={() => s !== status && run({ do: 'status', status: s })}>
                  <span className="flex-1">{STATUS_LABELS[s]}</span>
                  {s === status && (
                    <>
                      <span className="sr-only">, current</span>
                      <Icon name="check" size={16} />
                    </>
                  )}
                </Menu.Item>
              ))}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {error && <ErrorLine>{error}</ErrorLine>}
    </>
  )
}
