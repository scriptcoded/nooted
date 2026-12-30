import { useState, type ReactNode } from 'react'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AGENT_MODELS, AGENT_PROVIDERS, GO_MODELS, type AgentModel, type AgentModels, type AgentProvider, type GoModel, type GoModels } from '@nooted/shared/agent-settings'
import { currentUsage, evenPace, GO_MARK, weeklyMark, type GoKeyState, type GoUsage, type Usage, type UsageSettings } from '@nooted/shared/usage'
import { api } from '../../../../api.ts'
import { agentQuery, meQuery, projectQuery, toApiError } from '../../../../queries.ts'
import { Sidebar } from '../../../../quiet/Sidebar.tsx'
import { when } from '../../../../quiet/time.ts'
import { Button, cx, ErrorLine } from '../../../../quiet/ui.tsx'
import { useNow } from '../../../../quiet/useNow.ts'

export const Route = createFileRoute('/_quiet/projects/$projectId/agent')({
  component: AgentPage,
})

/** Figures older than this say when they were read. */
const OLD_MS = 15 * 60_000

function AgentPage() {
  const { projectId } = Route.useParams()
  const me = useQuery(meQuery)
  const tab = 'flex min-h-control items-center rounded-button px-3.5'
  return (
    <div className="flex min-h-dvh max-[760px]:flex-col">
      <Sidebar projectId={projectId} />
      <main className="mx-auto box-border flex w-full max-w-[760px] min-w-0 flex-1 flex-col gap-7 px-[clamp(16px,4vw,40px)] pt-11 pb-[72px] max-[760px]:pt-4">
        <header className="flex flex-col gap-3">
          <h1 className="text-title leading-[1.2] font-medium tracking-[-0.022em]">Agent</h1>
          {me.data?.isAdmin && (
            <nav aria-label="Project settings" className="-ml-3.5 flex gap-1">
              <Link to="/projects/$projectId/settings" params={{ projectId }} className={cx(tab, 'text-muted-foreground hover:bg-accent')}>
                Project
              </Link>
              <span aria-current="page" className={cx(tab, 'bg-accent font-medium')}>
                Agent
              </span>
            </nav>
          )}
        </header>
        {me.data &&
          (me.data.isAdmin ? (
            <Settings projectId={projectId} />
          ) : (
            <p data-testid="agent-admins-only">Only admins can see the agent’s usage and limits.</p>
          ))}
      </main>
    </div>
  )
}

function Settings({ projectId }: { projectId: string }) {
  const project = useQuery(projectQuery(projectId))
  const agent = useQuery(agentQuery(projectId))
  if (!project.data?.canManage) return null
  const { provider, triageModel, workModel, goTriageModel, goWorkModel } = project.data
  const onGo = provider === 'opencode_go'
  return (
    <>
      <ProviderForm projectId={projectId} provider={provider} />
      {onGo && <GoSection report={agent.data?.go} />}
      {onGo && <ModelForm projectId={projectId} title="Models" fields={GO_FIELDS} options={GO_OPTIONS} models={{ goTriageModel, goWorkModel }} testId="save-go-models" />}
      <Limits projectId={projectId} onGo={onGo} />
      <ModelForm projectId={projectId} title={onGo ? 'Claude models' : 'Models'} fields={MODEL_FIELDS} options={CLAUDE_OPTIONS} models={{ triageModel, workModel }} testId="save-models" />
    </>
  )
}

const PROVIDER_NAMES: Record<AgentProvider, string> = { claude: 'Claude', opencode_go: 'OpenCode Go' }

function ProviderForm({ projectId, provider }: { projectId: string; provider: AgentProvider }) {
  const [draft, setDraft] = useState<AgentProvider | null>(null)
  const { save, saved, setSaved } = useSaveProject(projectId, () => setDraft(null))
  const value = draft ?? provider
  return (
    <Section title="Provider">
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (value !== provider && !save.isPending) save.mutate({ provider: value })
        }}
      >
        <div className="flex flex-col gap-1.5">
          <label htmlFor="provider" className="font-medium">
            The agent works on
          </label>
          <select
            id="provider"
            data-testid="provider"
            value={value}
            onChange={(e) => {
              setSaved(false)
              setDraft(e.target.value as AgentProvider)
            }}
            aria-describedby="provider-help"
            className={SELECT}
          >
            {AGENT_PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_NAMES[p]}
              </option>
            ))}
          </select>
          <p id="provider-help" className="text-second text-muted-foreground">
            The same agent either way, on a different plan. OpenCode Go needs its key on the runner’s computer.
          </p>
        </div>
        {save.error && <ErrorLine>{save.error.message}</ErrorLine>}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="main" blocked={value === provider || save.isPending} data-testid="save-provider">
            Save
          </Button>
          <span role="status" className="text-second text-muted-foreground">
            {saved ? 'Saved. It applies from the agent’s next step.' : ''}
          </span>
        </div>
      </form>
    </Section>
  )
}

const GO_WINDOWS = [
  { key: 'fiveHour', name: '5-hour limit', testId: 'go-usage-five-hour' },
  { key: 'weekly', name: 'Weekly limit', testId: 'go-usage-weekly' },
  { key: 'monthly', name: 'Monthly limit', testId: 'go-usage-monthly' },
] as const

/** What the runner last said about OpenCode Go: its key, and how much of the plan is used. */
function GoSection({ report }: { report: { key: GoKeyState; usage: GoUsage | null } | null | undefined }) {
  const now = useNow(30_000)
  if (report === undefined) return null
  const usage = report?.usage
  return (
    <Section title="OpenCode Go usage">
      {report?.key === 'missing' ? (
        <div data-testid="go-key-missing">
          <p className="font-medium">The runner has no OpenCode Go key, so it uses Claude</p>
          <p className="text-muted-foreground">
            Enter the key on the runner’s computer with <code>nooted-runner go-key</code>. It is never stored in nooted.
          </p>
        </div>
      ) : report?.key === 'rejected' ? (
        <div data-testid="go-key-rejected">
          <p className="font-medium">OpenCode doesn’t take the runner’s key</p>
          <p className="text-muted-foreground">
            The agent’s steps fail until it is entered again with <code>nooted-runner go-key</code>.
          </p>
        </div>
      ) : !usage ? (
        <div data-testid="go-usage-unknown">
          <p className="font-medium">Usage unknown</p>
          <p className="text-muted-foreground">No runner has said how much of the plan is used, so nothing waits for it.</p>
        </div>
      ) : (
        <>
          {now - usage.readAt > OLD_MS && <p className="text-muted-foreground">These figures were read {when(usage.readAt, now)}. The runner hasn’t sent newer ones.</p>}
          {GO_WINDOWS.map((w) => {
            const open = usage[w.key] && usage[w.key]!.resetsAt > now ? usage[w.key]! : null
            return (
              <Meter key={w.key} name={w.name} testId={w.testId} used={open?.percent ?? 0} mark={GO_MARK}>
                <Key sample={<Line />}>Waits at {GO_MARK}%</Key>
                <span>{open ? `Resets ${resetTime(open.resetsAt, now)}` : 'No window is open'}</span>
              </Meter>
            )
          })}
        </>
      )}
    </Section>
  )
}

function Limits({ projectId, onGo }: { projectId: string; onGo: boolean }) {
  const agent = useQuery(agentQuery(projectId))
  const now = useNow(30_000)
  if (agent.isPending) return <p role="status" className="text-muted-foreground">Loading…</p>
  if (!agent.data) return <ErrorLine>The page couldn’t be loaded. {agent.error.message}</ErrorLine>
  const { settings, usage } = agent.data
  return (
    <>
      {agent.isError && <p role="status" className="text-second text-muted-foreground">nooted isn’t answering, so this may be out of date.</p>}
      <UsageSection title={onGo ? 'Claude usage' : 'Usage'} usage={usage} settings={settings} now={now} />
      {onGo && <p className="text-second text-muted-foreground">Claude is used for requests continued with Claude, and while the runner has no OpenCode Go key.</p>}
      <SettingsForm title={onGo ? 'Claude limits' : 'Limits'} projectId={projectId} settings={settings} />
    </>
  )
}

/** 'today 16:10', 'Tuesday 5 Jan, 01:00' */
function resetTime(ms: number, now: number): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString(undefined, { timeStyle: 'short' })
  if (d.toDateString() === new Date(now).toDateString()) return `today ${time}`
  return `${d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })}, ${time}`
}

function UsageSection({ title, usage, settings, now }: { title: string; usage: Usage | null; settings: UsageSettings; now: number }) {
  if (!usage) {
    return (
      <Section title={title}>
        <div data-testid="usage-unknown">
          <p className="font-medium">Usage unknown</p>
          <p className="text-muted-foreground">No runner has said how much of the plan is used, so nothing waits for it.</p>
        </div>
      </Section>
    )
  }
  const { fiveHour, weekly } = currentUsage(usage, now)
  const pace = weekly ? evenPace(now, weekly.resetsAt) : 0
  const mark = weekly ? weeklyMark(now, weekly.resetsAt, settings.aheadOfPace) : 0
  return (
    <Section title={title}>
      {now - usage.readAt > OLD_MS && (
        <p data-testid="usage-old" className="text-muted-foreground">
          These figures were read {when(usage.readAt, now)}. The runner hasn’t sent newer ones.
        </p>
      )}
      <Meter name="5-hour limit" testId="usage-five-hour" used={fiveHour?.percent ?? 0} mark={settings.fiveHourMark}>
        <Key sample={<Line />}>Waits at {settings.fiveHourMark}%</Key>
        <span>{fiveHour ? `Resets ${resetTime(fiveHour.resetsAt, now)}` : 'No window is open'}</span>
      </Meter>
      {weekly ? (
        <Meter name="Weekly limit" testId="usage-weekly" used={weekly.percent} mark={Math.floor(mark)} pace={Math.floor(pace)}>
          <Key sample={<Line dotted />}>Even pace {Math.floor(pace)}%</Key>
          <Key sample={<Line />}>Waits at {Math.floor(mark)}%</Key>
          <Key sample={<span className="h-3 w-4" style={HATCH} />}>Allowed lead</Key>
          <span>Resets {resetTime(weekly.resetsAt, now)}</span>
        </Meter>
      ) : (
        <p className="text-muted-foreground">The plan reports no weekly limit.</p>
      )}
    </Section>
  )
}

const HATCH = { backgroundImage: 'repeating-linear-gradient(135deg, var(--nt-text) 0 1.5px, transparent 1.5px 5px)' }

const Line = ({ dotted }: { dotted?: boolean }) => <span className={cx('h-3.5 border-0 border-l-2 border-foreground', dotted ? 'border-dotted' : 'border-solid')} />

function Key({ sample, children }: { sample: ReactNode; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5">
      <span aria-hidden="true" className="flex">
        {sample}
      </span>
      {children}
    </span>
  )
}

/** A bar of what is used, with the mark as a solid line. With `pace`, a dotted line there and the lead shaded. */
function Meter({ name, testId, used, mark, pace, children }: { name: string; testId: string; used: number; mark: number; pace?: number; children: ReactNode }) {
  const at = (percent: number) => `${Math.min(100, Math.max(0, percent))}%`
  const shown = Math.round(used)
  return (
    <div data-testid={testId} className="flex flex-col gap-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="font-medium">{name}</h3>
        <span className="tabular-nums">{shown}% used</span>
      </div>
      <div
        role="meter"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, shown)}
        aria-valuetext={`${shown}% used, waits at ${mark}%${pace === undefined ? '' : `, even pace ${pace}%`}`}
        className="relative my-1 h-4"
      >
        <div className="absolute inset-0 overflow-hidden rounded-mark bg-accent">
          <div className="h-full bg-muted-foreground" style={{ width: at(used) }} />
          {pace !== undefined && <div className="absolute inset-y-0" style={{ left: at(pace), width: at(mark - pace), ...HATCH }} />}
        </div>
        {pace !== undefined && <div className="absolute -inset-y-1.5 -ml-px border-0 border-l-2 border-dotted border-foreground" style={{ left: at(pace) }} />}
        <div className="absolute -inset-y-1.5 -ml-px border-0 border-l-2 border-solid border-foreground" style={{ left: at(mark) }} />
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-second text-muted-foreground tabular-nums">{children}</div>
    </div>
  )
}

const FIELDS = [
  { key: 'fiveHourMark', label: '5-hour mark', unit: '%', min: 1, max: 100, help: 'New work waits while 5-hour usage is at or above this.' },
  { key: 'aheadOfPace', label: 'Ahead of pace by at most', unit: '%', min: 0, max: 100, help: 'How far weekly usage may be ahead of the share of the week that has passed. Never above 95% in total.' },
] as const

function SettingsForm({ title, projectId, settings }: { title: string; projectId: string; settings: UsageSettings }) {
  const queryClient = useQueryClient()
  // Only what was typed; the rest follows the server.
  const [draft, setDraft] = useState<Partial<Record<keyof UsageSettings, string>>>({})
  const [saved, setSaved] = useState(false)
  const save = useMutation({
    mutationFn: async (json: Partial<UsageSettings>) => {
      const res = await api.projects[':id'].agent.$patch({ param: { id: projectId }, json })
      if (!res.ok) throw await toApiError(res)
      return res.json()
    },
    onSuccess: (data) => {
      queryClient.setQueryData(agentQuery(projectId).queryKey, data)
      setDraft({})
      setSaved(true)
    },
  })
  const invalid = FIELDS.filter((f) => {
    const text = draft[f.key]
    return text !== undefined && !(/^\d+$/.test(text.trim()) && Number(text) >= f.min && Number(text) <= f.max)
  })
  const changed = Object.fromEntries(FIELDS.flatMap((f) => (draft[f.key] !== undefined && Number(draft[f.key]) !== settings[f.key] ? [[f.key, Number(draft[f.key])]] : [])))
  const nothing = Object.keys(changed).length === 0

  return (
    <Section title={title}>
      <form
        noValidate
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (!nothing && !invalid.length && !save.isPending) save.mutate(changed)
        }}
      >
        {FIELDS.map((f) => {
          const bad = invalid.includes(f)
          return (
            <div key={f.key} className="flex flex-col gap-1.5">
              <label htmlFor={f.key} className="font-medium">
                {f.label}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id={f.key}
                  data-testid={f.key}
                  type="number"
                  inputMode="numeric"
                  min={f.min}
                  max={f.max}
                  value={draft[f.key] ?? String(settings[f.key])}
                  onChange={(e) => {
                    setSaved(false)
                    setDraft({ ...draft, [f.key]: e.target.value })
                  }}
                  aria-invalid={bad || undefined}
                  aria-describedby={`${f.key}-help`}
                  className="min-h-control w-24 rounded-option border border-solid border-muted-foreground px-3! tabular-nums"
                />
                <span aria-hidden="true">{f.unit}</span>
              </div>
              <p id={`${f.key}-help`} className="text-second text-muted-foreground">
                {f.help}
              </p>
              {bad && <ErrorLine>{`Give a whole number from ${f.min} to ${f.max}.`}</ErrorLine>}
            </div>
          )
        })}
        {save.error && <ErrorLine>{save.error.message}</ErrorLine>}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="main" blocked={nothing || invalid.length > 0 || save.isPending} data-testid="save-limits">
            Save
          </Button>
          <span role="status" className="text-second text-muted-foreground">
            {saved ? 'Saved. It applies to waiting work too.' : ''}
          </span>
        </div>
      </form>
    </Section>
  )
}

const MODEL_FIELDS = [
  { key: 'triageModel', label: 'Before work starts', help: 'Reads the request, asks and plans.' },
  { key: 'workModel', label: 'From In progress', help: 'Makes the change. What it hands to subagents runs on Sonnet.' },
] as const

const GO_FIELDS = [
  { key: 'goTriageModel', label: 'Before work starts', help: 'Reads the request, asks and plans.' },
  { key: 'goWorkModel', label: 'From In progress', help: 'Makes the change, subagents included.' },
] as const

const MODEL_NAMES: Record<AgentModel, string> = { sonnet: 'Sonnet', opus: 'Opus' }
const CLAUDE_OPTIONS = AGENT_MODELS.map((id) => ({ id, name: MODEL_NAMES[id] }))
const GO_OPTIONS = GO_MODELS.map(({ id, name }) => ({ id, name }))

const SELECT = 'min-h-control w-60 max-w-full rounded-option border border-solid border-muted-foreground bg-card px-3!'

type ProjectPatch = Partial<AgentModels & GoModels & { provider: AgentProvider }>

/** Saves part of a project and reads it again. */
function useSaveProject(projectId: string, onSaved: () => void) {
  const queryClient = useQueryClient()
  const [saved, setSaved] = useState(false)
  const save = useMutation({
    mutationFn: async (json: ProjectPatch) => {
      const res = await api.projects[':id'].$patch({ param: { id: projectId }, json })
      if (!res.ok) throw await toApiError(res)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['project', projectId] })
      onSaved()
      setSaved(true)
    },
  })
  return { save, saved, setSaved }
}

type ModelKey = keyof AgentModels | keyof GoModels

function ModelForm({
  projectId,
  title,
  fields,
  options,
  models,
  testId,
}: {
  projectId: string
  title: string
  fields: readonly { key: ModelKey; label: string; help: string }[]
  options: { id: AgentModel | GoModel; name: string }[]
  models: ProjectPatch
  testId: string
}) {
  // Only what was chosen; the rest follows the server.
  const [draft, setDraft] = useState<ProjectPatch>({})
  const { save, saved, setSaved } = useSaveProject(projectId, () => setDraft({}))
  const changed = Object.fromEntries(fields.flatMap((f) => (draft[f.key] && draft[f.key] !== models[f.key] ? [[f.key, draft[f.key]]] : [])))
  const nothing = Object.keys(changed).length === 0

  return (
    <Section title={title}>
      <form
        className="flex flex-col gap-5"
        onSubmit={(e) => {
          e.preventDefault()
          if (!nothing && !save.isPending) save.mutate(changed)
        }}
      >
        {fields.map((f) => (
          <div key={f.key} className="flex flex-col gap-1.5">
            <label htmlFor={f.key} className="font-medium">
              {f.label}
            </label>
            <select
              id={f.key}
              data-testid={f.key}
              value={draft[f.key] ?? models[f.key]}
              onChange={(e) => {
                setSaved(false)
                setDraft({ ...draft, [f.key]: e.target.value })
              }}
              aria-describedby={`${f.key}-help`}
              className={SELECT}
            >
              {options.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
            <p id={`${f.key}-help`} className="text-second text-muted-foreground">
              {f.help}
            </p>
          </div>
        ))}
        {save.error && <ErrorLine>{save.error.message}</ErrorLine>}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="main" blocked={nothing || save.isPending} data-testid={testId}>
            Save
          </Button>
          <span role="status" className="text-second text-muted-foreground">
            {saved ? 'Saved. It applies from the agent’s next step.' : ''}
          </span>
        </div>
      </form>
    </Section>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-5 border-0 border-t border-solid border-border pt-5">
      <h2 className="text-round font-medium">{title}</h2>
      {children}
    </section>
  )
}
