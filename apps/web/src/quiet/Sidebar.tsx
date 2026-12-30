import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Dialog } from '@base-ui/react/dialog'
import { Menu } from '@base-ui/react/menu'
import { GROUP_LABELS, requestStatus, requestTitle, type RequestGroup, type RequestStatusView } from '@nooted/shared/request-status'
import { feedbackQuery, meQuery, projectQuery, projectsQuery } from '../queries.ts'
import { signOut } from './session.ts'
import { shortAge } from './time.ts'
import { AlertSign, cx, ErrorLine, Icon, menuItem, menuPopup } from './ui.tsx'
import { useNow } from './useNow.ts'
import { usePause } from './usePause.ts'

const ORDER: RequestGroup[] = ['needs_you', 'waiting', 'agent', 'in_progress', 'dev_only', 'production', 'done']
/** Finished groups only grow, so they start short. */
const SHORT = 6
const isFinished = (g: RequestGroup) => g === 'done' || g === 'production'

interface Row {
  id: string
  title: string
  note: string
  updatedAt: number
  view: RequestStatusView
}

function useRows(projectId: string) {
  const now = useNow(30_000)
  // Like the list screen, but also looks for new requests while nothing is running.
  const items = useQuery({ ...feedbackQuery(projectId), refetchInterval: (q) => (q.state.data?.items.some((i) => i.activity && !i.activity.stale) ? 5000 : 15_000) })
  const rows = useMemo<Row[] | undefined>(
    () =>
      items.data?.items
        .map((i) => ({ id: i.id, title: i.title ?? requestTitle(i.note), note: i.note, updatedAt: i.updatedAt, view: requestStatus({ status: i.status, activity: i.activity, deployment: i.deployment ?? undefined, now }) }))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [items.data, now],
  )
  return { rows, now, error: items.error, needsYou: rows?.filter((r) => r.view.group === 'needs_you').length ?? 0 }
}

/** The request list: a column on wide screens, behind a button on narrow ones. */
export function Sidebar({ projectId, itemId }: { projectId: string; itemId?: string }) {
  const list = useRows(projectId)
  const project = useQuery(projectQuery(projectId))
  const [open, setOpen] = useState(false)
  const { paused } = usePause()
  const content = <SidebarContent projectId={projectId} projectName={project.data?.name} itemId={itemId} list={list} onNavigate={() => setOpen(false)} />
  return (
    <>
      <aside aria-label="Request list" className="sticky top-0 h-dvh w-64 shrink-0 overflow-y-auto bg-sidebar max-[760px]:hidden">
        {content}
      </aside>
      <div className="flex items-center justify-between gap-3 px-4 py-2 min-[761px]:hidden">
        <Dialog.Root open={open} onOpenChange={setOpen}>
          <Dialog.Trigger
            data-testid="open-request-list"
            aria-label={`Open the request list.${list.needsYou ? ` ${list.needsYou} need${list.needsYou === 1 ? 's' : ''} you` : ''}`}
            className="relative flex min-h-control min-w-control items-center gap-2.5"
          >
            <Icon name="menu" />
            <Brand />
            {list.needsYou > 0 && <span aria-hidden="true" className="size-2 rounded-full bg-turn" />}
          </Dialog.Trigger>
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-10 bg-black/50" />
            <Dialog.Popup className="nt fixed inset-y-0 left-0 z-10 w-[min(320px,88vw)] overflow-y-auto bg-sidebar outline-none">
              <Dialog.Title className="sr-only">Requests</Dialog.Title>
              {content}
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>
        {paused && <PauseNotice by={paused.by} testId="pause-notice-narrow" className="mr-auto text-small" />}
        <span className="min-w-0 truncate text-muted-foreground">{project.data?.name}</span>
      </div>
    </>
  )
}

const Brand = () => <span className="text-lg font-semibold tracking-[-0.02em]">nooted</span>

const ROW = 'flex min-h-row items-center gap-2.5 rounded-row px-2 hover:bg-accent'

function SidebarContent({
  projectId,
  projectName,
  itemId,
  list,
  onNavigate,
}: {
  projectId: string
  projectName: string | undefined
  itemId: string | undefined
  list: ReturnType<typeof useRows>
  onNavigate: () => void
}) {
  const me = useQuery(meQuery)
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<RequestGroup | null>(null)
  const term = search.trim().toLowerCase()
  const { rows, now } = list
  const row = (r: Row) => (
    <li key={r.id}>
      <Link
        to="/projects/$projectId/feedback/$itemId"
        params={{ projectId, itemId: r.id }}
        onClick={onNavigate}
        aria-current={r.id === itemId ? 'page' : undefined}
        className={cx(ROW, r.id === itemId && 'bg-accent')}
      >
        {r.view.icon === 'alert' && <AlertSign size={14} className="-mx-[3px]" />}
        {r.view.icon === 'turn' && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-turn" />}
        <span className="min-w-0 flex-1 truncate" title={r.title}>
          {r.title}
        </span>
        {r.view.icon === 'alert' && <span className="sr-only">, {r.view.title}</span>}
        <span className="shrink-0 text-tiny text-muted-foreground">{shortAge(r.updatedAt, now)}</span>
      </Link>
    </li>
  )

  let groups: ReactNode = null
  if (rows && term) {
    const found = rows.filter((r) => `${r.title}\n${r.note}`.toLowerCase().includes(term))
    groups = <Group name={found.length === 0 ? 'Nothing found' : `${found.length} found`}>{found.map(row)}</Group>
  } else if (rows) {
    groups = ORDER.map((g) => {
      const all = rows.filter((r) => r.view.group === g)
      if (all.length === 0) return null
      const short = isFinished(g) && expanded !== g && all.length > SHORT + 1
      return (
        <Group key={g} name={GROUP_LABELS[g]}>
          {(short ? all.filter((r, i) => i < SHORT || r.id === itemId) : all).map(row)}
          {short && (
            <li>
              <button type="button" onClick={() => setExpanded(g)} className={cx(ROW, 'w-full text-muted-foreground')}>
                Show all {all.length}
              </button>
            </li>
          )}
        </Group>
      )
    })
  }

  return (
    <div className="flex min-h-full flex-col gap-3.5 px-2 py-2.5 text-side">
      <div className="flex min-h-control items-center justify-between gap-2 px-2">
        <Link to="/" className="flex min-h-control items-center">
          <Brand />
        </Link>
        <ProjectSwitcher projectId={projectId} name={projectName} />
      </div>
      <nav aria-label="Requests" className="flex flex-col gap-3.5">
        <label className={cx(ROW, 'cursor-text')}>
          <Icon name="search" />
          <input
            type="search"
            aria-label="Search requests"
            placeholder="Search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="min-w-0 flex-1 outline-none [&::-webkit-search-cancel-button]:hidden"
          />
        </label>
        {list.error && !rows && <ErrorLine>The list couldn’t be loaded. {list.error.message}</ErrorLine>}
        {groups}
      </nav>
      <div className="mt-auto flex flex-col gap-0.5">
        <PauseControl />
        {me.data?.isAdmin && (
          <Link to="/projects/$projectId/settings" params={{ projectId }} className={ROW}>
            <Icon name="settings" />
            Project settings
          </Link>
        )}
        {me.data && <UserMenu name={me.data.name || me.data.email} />}
      </div>
    </div>
  )
}

function PauseNotice({ by, testId, className }: { by: string; testId: string; className?: string }) {
  return (
    <p role="status" data-testid={testId} className={cx('flex min-w-0 items-start gap-2.5', className)}>
      <Icon name="pause" className="mt-0.5" />
      <span className="min-w-0 wrap-anywhere">
        <strong className="font-semibold">Agent work is paused</strong> by {by}
      </span>
    </p>
  )
}

/** That agent work is paused, for everyone, and for admins the button that pauses and resumes it. */
function PauseControl() {
  const { paused, toggle, label, busy, error } = usePause()
  return (
    <>
      {paused && <PauseNotice by={paused.by} testId="pause-notice" className="px-2 py-1.5" />}
      {toggle && (
        <button type="button" disabled={busy} onClick={toggle} data-testid="pause-button" className={cx(ROW, 'text-left disabled:opacity-60')}>
          <Icon name={paused ? 'play' : 'pause'} className="mx-px" />
          {label}
        </button>
      )}
      {error && <ErrorLine>{error}</ErrorLine>}
    </>
  )
}

function Group({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section aria-label={name} className="flex flex-col gap-0.5" data-testid="request-group">
      <h2 className="px-2 pb-0.5 text-small text-muted-foreground">{name}</h2>
      <ul className="flex flex-col gap-0.5">{children}</ul>
    </section>
  )
}

function ProjectSwitcher({ projectId, name }: { projectId: string; name: string | undefined }) {
  const navigate = useNavigate()
  const projects = useQuery(projectsQuery)
  if (!name) return null
  return (
    <Menu.Root>
      <Menu.Trigger aria-label={`Project: ${name}. Change project`} className="flex min-h-control min-w-0 items-center gap-1.5 px-1 text-muted-foreground">
        <span className="truncate">{name}</span>
        <Icon name="chevron" size={14} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={4} align="end" className="z-20">
          <Menu.Popup className={cx(menuPopup, 'min-w-[200px] max-w-[calc(100vw-16px)]')}>
            {(projects.data ?? []).map((p) => (
              <Menu.Item key={p.id} className={menuItem} onClick={() => void navigate({ to: '/projects/$projectId', params: { projectId: p.id } })}>
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                {p.id === projectId && <Icon name="check" size={16} />}
              </Menu.Item>
            ))}
            <Menu.Separator className="mx-3.5 my-1.5 h-px bg-border" />
            <Menu.Item className={menuItem} onClick={() => void navigate({ to: '/' })}>
              All projects
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}

function UserMenu({ name }: { name: string }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  return (
    <Menu.Root>
      <Menu.Trigger aria-label={`Account: ${name}`} data-testid="user-menu-button" className={cx(ROW, 'text-left')}>
        <span aria-hidden="true" className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-foreground text-tiny font-semibold text-sidebar">
          {[...name][0]?.toUpperCase()}
        </span>
        <span className="min-w-0 truncate">{name}</span>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner sideOffset={8} side="top" align="start" className="z-20">
          <Menu.Popup className={cx(menuPopup, 'w-[240px]')}>
            <Menu.Item className={menuItem} data-testid="menu-connected-agents" onClick={() => void navigate({ to: '/settings/agents' })}>
              Connected agents
            </Menu.Item>
            <Menu.Item className={menuItem} data-testid="menu-sign-out" onClick={() => void signOut(queryClient)}>
              Sign out
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  )
}
