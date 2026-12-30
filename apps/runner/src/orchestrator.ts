import { CLAUDE_CODE } from '@nooted/shared/agent-reply'
import { DEFAULT_GO_MODELS, type AgentProvider, type AgentSettings } from '@nooted/shared/agent-settings'
import { DEFAULT_USAGE_SETTINGS, goHoldFor, holdFor, isGoReason, type Hold, type LimitReason, type Usage } from '@nooted/shared/usage'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import type { AgentDriver, Phase, TurnInput } from './agent.ts'
import { matchesProtected, type BringInOptions, type BroughtIn, type SaveWorkOptions, type SaveWorkResult } from './git.ts'
import { ACTIVITY_TEXT, attentionDetail, createActivityReporter, releaseCause, type AttentionCause } from './activity.ts'
import { NeedsLoginError } from './auth.ts'
import type { OriginStatus } from './clients.ts'
import { createRepoLock, type CloneManager, type RepoLock } from './clones.ts'
import type { DeploymentChecker } from './deployments.ts'
import type { GoAccess } from './go.ts'
import type { Logger } from './log.ts'
import type { PreviewManifest } from './manifest.ts'
import { chooseModels, modelSetup, type ProjectModels } from './models.ts'
import { NootedToolError, type AgentActivityState, type ChangeEntry, type GoReport, type NootedClient } from './nooted-client.ts'
import { dirname } from 'node:path'
import { sameOrigin } from './origin.ts'
import { previewHostFor } from './preview-domain.ts'
import { DEFAULT_COST_LIMIT_USD, type ProjectRegistry, type ResolvedProject } from './projects.ts'
import { commandEnv, describeFailedCheck, isolationEnv, SlotsExhaustedError, tailLines, type PreviewRunner, type SlotAllocator } from './procs.ts'
import { systemPrompt, turnPrompt } from './prompt.ts'
import type { ReleaseFn, ReleaseOutcome } from './release-types.ts'
import type { RunningProcess } from './spawn.ts'
import { projectKey, requestKey, type RequestPhase, type RequestSettings, type StateStore, type TrackedRequest } from './state.ts'
import type { SessionHandle, ToolServer } from './tools.ts'
import { waitForTunnel } from './tunnel-ready.ts'
import type { TunnelHandle, TunnelManager } from './tunnel.ts'
import type { UsageReader, UsageWindows } from './usage.ts'
import { branchFor, type WorktreeManager } from './worktree.ts'

const STEP_TIMEOUT_MS = 10 * 60_000
const PREPARE_RETRY_MS = 60_000
const PUSH_RETRY_MS = 30_000
/** Pause between probes of an address that did not answer in time. */
const LATE_PROBE_MS = 15_000
const MAX_COMMENT = 4000
/** How often the server is told the plan's usage. */
const USAGE_REPORT_MS = 5 * 60_000
/** A held step is checked again at least this often. */
const HOLD_RECHECK_MS = 5 * 60_000
/** The hold of an admin's pause: no end time, and nothing runs past it. */
const PAUSED: Hold = { reason: 'paused', until: null }
const LIMIT_NAMES: Record<LimitReason, string> = {
  five_hour: '5-hour usage limit',
  weekly: 'weekly usage limit',
  go_five_hour: 'OpenCode Go 5-hour limit',
  go_weekly: 'OpenCode Go weekly limit',
  go_monthly: 'OpenCode Go monthly limit',
}
const DEFAULT_TODO = 'Reply with a comment, or change the status of this request, and the runner will pick it up again.'

// The default per-request spend cap now lives in the resolved settings (projects.ts); re-exported for callers.
export { DEFAULT_COST_LIMIT_USD }

/** Thrown out of run() when every origin the runner works with needs a login: there is nothing left to do. */
export class NoUsableOriginError extends Error {
  readonly origins: string[]
  constructor(origins: string[]) {
    super(`No usable Nooted origin: sign in again with ${origins.map((o) => `\`nooted-runner login ${o}\``).join(' or ')}, then start the runner.`)
    this.name = 'NoUsableOriginError'
    this.origins = origins
  }
}

/** The Nooted client calls the orchestrator makes (one client per origin, see OrchestratorDeps.nootedFor). */
export type OrchestratorNooted = Pick<
  NootedClient,
  'listProjects' | 'listChanges' | 'listChangesAll' | 'getStatus' | 'getRequest' | 'addComment' | 'uploadAttachment' | 'setPreviewUrl' | 'setStatus' | 'setAgentActivity' | 'syncUsage' | 'recordMerge'
>

const settingsOf = (p: ResolvedProject): RequestSettings => ({
  repo: p.repo,
  ...(p.model ? { model: p.model } : {}),
  costLimitUsd: p.costLimitUsd,
  protectedPaths: [...p.protectedPaths],
  remote: p.remote,
})

export type OrchestratorConfig = {
  maxActive: number
  pollIntervalMs: number
  commentDebounceMs: number
  turnTimeoutMs: number
  triageTimeoutMs: number
}

export type OrchestratorDeps = {
  config: OrchestratorConfig
  state: StateStore
  /**
   * The Nooted client of an origin. Calls should go through the client registry's guard so a NeedsLoginError
   * marks only that origin (see clients.ts `guardedClient`).
   */
  nootedFor(origin: string): OrchestratorNooted
  /** Sign-in state of an origin; a `needs_login` origin is skipped (no polling, no turns) until a call works again. */
  originStatus(origin: string): OriginStatus
  /** Resolved projects (global entries and repo-local settings under the trust rules). */
  projects: Pick<ProjectRegistry, 'resolveAll' | 'resolveForRepo' | 'projectFor'>
  worktrees: Pick<WorktreeManager, 'prepareRepo' | 'uniqueBranch' | 'create' | 'remove'>
  /** The lock shared with release and the clone manager. */
  lock?: RepoLock
  /** The runner's own clones, kept up to date from tick(). */
  clones?: Pick<CloneManager, 'refreshDue' | 'entries' | 'interruptedMerges' | 'recoverRejected' | 'endMerge'>
  git: {
    snapshotCommit(opts: { cwd: string; message: string }): Promise<{ sha: string; committed: boolean }>
    /** Safety net before a dismissed or done request's worktree and branch are deleted. */
    saveWork(opts: SaveWorkOptions): Promise<SaveWorkResult>
    /** Merges the default branch into a request's branch (see git.ts). */
    bringIn(opts: BringInOptions): Promise<BroughtIn>
    mergeInProgress(cwd: string): Promise<boolean>
    unmergedPaths(cwd: string): Promise<string[]>
    unresolvedPaths(cwd: string, paths: string[]): Promise<string[]>
    abortMerge(cwd: string): Promise<void>
    restoreBranch(opts: { cwd: string; sha: string }): Promise<boolean>
  }
  /** Read from the MAIN checkout (repo path), never a worktree. null = absent; may throw ManifestError. */
  loadManifest(repoPath: string): PreviewManifest | null
  loadGuidance(repoPath: string): string | null
  slots: SlotAllocator
  preview: PreviewRunner
  tunnels: TunnelManager
  /** Set when previews are served under the user's own domain: each request then has a lasting host name. */
  previewDomain?: string
  agent: Pick<AgentDriver, 'runTurn'>
  tools: Pick<ToolServer, 'registerSession'>
  release: ReleaseFn
  /** Checks where merged changes are running; started from tick() and never waited for. */
  deployments?: DeploymentChecker
  /** Reads how much of the Claude plan is used. Without it only the figures of agent turns are known. */
  usage?: UsageReader
  /** OpenCode Go's key and usage. Without it, or without a key, projects set to Go run on Claude. */
  go?: GoAccess
  logger: Pick<Logger, 'info' | 'warn' | 'error' | 'forRequest'>
  /** Release steps run, but nothing is merged or pushed. */
  dryRun?: boolean
  /** Written after each completed polling pass of `run`, so that a health check can tell a stuck loop from a working one. */
  heartbeatFile?: string
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Session id generator (default crypto.randomUUID). */
  newSessionId?: () => string
  /** Worktree existence check used by recovery (default fs.existsSync). */
  pathExists?: (path: string) => boolean
  /** fetch used to see whether a tunnel URL answers after it is published (default: global fetch). */
  fetch?: typeof fetch
  /** Starts the activity heartbeat timer and returns its cancel function (default: unref'd setInterval, 20 s). Tests inject a fake. */
  activityTimer?: (fn: () => void, ms: number) => () => void
}

export type Orchestrator = {
  /** One polling pass: recover (first call), poll projects, start/advance requests. Does NOT wait for agent turns; see idle(). */
  tick(): Promise<void>
  /** Resolves when no request job (turn, preview start, release, teardown) or background call is in flight. */
  idle(): Promise<void>
  /** Loops tick() every pollIntervalMs until the signal aborts. Rejects with NoUsableOriginError when every origin needs a login. */
  run(signal: AbortSignal): Promise<void>
  /** Stops tunnels and dev servers and unregisters sessions; state stays as is so a restart recovers it. */
  shutdown(): Promise<void>
  /** Starts tracking an item regardless of its age. Throws when it is Done or Dismissed. `origin` is needed only when several origins have that project id. */
  adopt(itemId: string, projectId: string, origin?: string): Promise<void>
  status(): TrackedRequest[]
}

type Live = {
  session?: SessionHandle
  proc?: RunningProcess
  tunnel?: TunnelHandle
  port?: number
  env?: Record<string, string>
  previewUrl?: string | null
  tornDown?: boolean
  /** Cancels the wait for the current tunnel URL to answer. */
  tunnelAbort?: AbortController
  tunnelWaiting?: boolean
}

type Action = () => Promise<void>
type TurnOk = { ok: true; text: string; silent: boolean }
type TurnOutcome = TurnOk | { ok: false }
type PreviewOutcome = 'ok' | 'wait' | 'failed'
/** What bringing the default branch in did before a round: the files to resolve, and what the closing comment says. */
type Synced = { conflicts: string[]; note: string | null }

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** One-line, length-limited form of a message for log lines. */
const snippet = (text: string, max = 100): string => {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}
const cap = (s: string) => (s.length > MAX_COMMENT ? s.slice(0, MAX_COMMENT - 1) + '…' : s)
const ended = (status: string) => status === 'done' || status === 'dismissed'

export function createOrchestrator(deps: OrchestratorDeps): Orchestrator {
  const { config, state, logger } = deps
  const lock = deps.lock ?? createRepoLock()
  const now = deps.now ?? Date.now
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const newSessionId = deps.newSessionId ?? randomUUID
  const pathExists = deps.pathExists ?? existsSync

  /** Latest list_changes entry per item (the cheap source for status, approved and comment info). */
  const cache = new Map<string, ChangeEntry>()
  /**
   * What Nooted last said about each project's agent, by project key; null from a server that says nothing. In
   * memory only: no agent step starts before the project has been heard from.
   */
  const agents = new Map<string, AgentSettings | null>()
  /** `model` settings of files that are not used, logged once each. */
  const modelNoted = new Set<string>()
  const lives = new Map<string, Live>()
  const running = new Map<string, Promise<void>>()
  const background = new Set<Promise<unknown>>()
  const starting = new Set<string>()
  const debounce = new Map<string, { at: number; commentAt: number }>()
  /** The model of each request's latest turn. */
  const turnModels = new Map<string, string>()
  const nextPrepareAt = new Map<string, number>()
  const nextPushAt = new Map<string, number>()
  /** Tracked items list_changes did not return during a cache refresh (not retried every tick). */
  const unfound = new Set<string>()
  /** Comment-time batch handed to the agent for each turn in flight. */
  const turnBatch = new Map<string, number>()
  /** Newest human comment time seen while a turn was running (the latest entry may later show an agent comment). */
  const pendingHuman = new Map<string, number>()
  /** Cause of each request's current attention (memory only; after a restart it reads as the generic phrase). */
  const causes = new Map<string, AttentionCause>()
  /** Result of the pre-cleanup save per request (so a retried removal does not save twice), and who was warned. */
  const savedWork = new Map<string, SaveWorkResult>()
  const saveWarned = new Set<string>()
  let stopping = false
  let recovered = false

  const activity = createActivityReporter({
    nootedFor: (origin) => deps.nootedFor(origin),
    isUsable: (origin) => deps.originStatus(origin).state === 'ok',
    isTracked: (key) => state.get(key) !== undefined,
    logger,
    ...(deps.activityTimer ? { setInterval: deps.activityTimer } : {}),
  })
  /** Report a request's current activity (text composed here, never from agent output). */
  function act(id: string, s: AgentActivityState, detail: string, hold?: Hold): void {
    const req = state.get(id)
    if (!req || stopping) return
    activity.set(id, req.origin, req.itemId, s, detail, hold)
  }
  const actHeld = (id: string, hold: Hold) =>
    hold.reason === 'paused' ? act(id, 'held', ACTIVITY_TEXT.paused, PAUSED) : act(id, 'held', ACTIVITY_TEXT.held, { reason: hold.reason, until: hold.until })
  /** What the request is doing when no job is working on it: waiting for a person, a slot, or needing attention. */
  function rest(id: string): void {
    const req = state.get(id)
    if (!req || stopping || req.phase === 'done' || lives.get(id)?.tunnelWaiting) return
    const e = cache.get(id)
    if (e && ended(e.status)) return
    if (req.hold) return actHeld(id, req.hold)
    switch (req.phase) {
      case 'triage':
        if (!req.worktreePath) act(id, 'queued', ACTIVITY_TEXT.queued)
        else act(id, 'waiting', ACTIVITY_TEXT.waitingReply)
        return
      case 'discussion':
        return act(id, 'waiting', ACTIVITY_TEXT.waitingReply)
      case 'review':
        return act(id, 'waiting', ACTIVITY_TEXT.waitingReview)
      case 'implementing':
        return act(id, 'queued', ACTIVITY_TEXT.queued)
      case 'releasing':
      case 'push_pending':
        return act(id, 'releasing', ACTIVITY_TEXT.releasing)
      case 'needs_attention':
        return act(id, 'needs_attention', attentionDetail(causes.get(id)))
    }
  }

  const keyOf = (r: TrackedRequest) => requestKey(r.origin, r.itemId)
  const nc = (r: TrackedRequest) => deps.nootedFor(r.origin)
  const rlog = (r: TrackedRequest, name: string) => logger.forRequest(r.itemId, name, r.origin)
  const usable = (origin: string) => deps.originStatus(origin).state === 'ok'
  /** No longer in `origins`: its requests are set aside, with nothing running, until the config lists it again. */
  const untrusted = (origin: string) => deps.originStatus(origin).state === 'untrusted'
  /** Requests whose repo settings stopped resolving: warned once each. */
  const settingsWarned = new Set<string>()
  /** Origins we already logged as skipped (cleared when usable again). */
  const skippedOrigins = new Set<string>()
  /** Origins of the latest resolution (for the "nothing usable" exit). */
  let activeOrigins: string[] = []
  const live = (id: string): Live => {
    let l = lives.get(id)
    if (!l) lives.set(id, (l = {}))
    return l
  }
  const patch = (id: string, p: Partial<TrackedRequest>): TrackedRequest => {
    const before = state.get(id)?.phase
    const r = state.update(id, p)
    state.save()
    if (before !== undefined && p.phase !== undefined && p.phase !== before) logger.info(`${id}: ${before} -> ${p.phase}`)
    return r
  }
  const track = <T>(p: Promise<T>): Promise<T> => {
    background.add(p)
    const done = () => void background.delete(p)
    p.then(done, done)
    return p
  }

  async function comment(id: string, body: string): Promise<void> {
    const req = state.get(id)
    if (!req) return
    try {
      // The runner only passes these on; they are part of the same conversation as the agent's own.
      await nc(req).addComment(req.itemId, cap(body), undefined, { agent: CLAUDE_CODE })
    } catch (e) {
      logger.error(`comment on ${id} failed: ${errMsg(e)}`)
    }
  }

  /** Time of the newest human comment we know of: from the latest entry, or seen mid-turn. */
  function humanAt(id: string, e: ChangeEntry | undefined): number {
    const fromEntry = e && e.latestCommentAuthorKind === 'user' && e.latestCommentAt !== null ? e.latestCommentAt : 0
    return Math.max(fromEntry, pendingHuman.get(id) ?? 0)
  }
  const userCommentAt = (req: TrackedRequest, e: ChangeEntry | undefined) => Math.max(req.handledCommentAt, humanAt(keyOf(req), e))
  const newComment = (req: TrackedRequest, e: ChangeEntry) => humanAt(keyOf(req), e) > req.handledCommentAt

  /** While a turn runs, remember human comments newer than what that turn was given. */
  function noteDuringTurn(id: string, e: ChangeEntry): void {
    const batch = turnBatch.get(id)
    if (batch === undefined) return
    if (e.latestCommentAuthorKind === 'user' && e.latestCommentAt !== null && e.latestCommentAt > batch) {
      pendingHuman.set(id, Math.max(pendingHuman.get(id) ?? 0, e.latestCommentAt))
    }
  }

  /** Debounced: true once the newest human comment has been quiet for commentDebounceMs. */
  function settled(id: string, e: ChangeEntry): boolean {
    const at = humanAt(id, e)
    let d = debounce.get(id)
    if (!d || d.commentAt !== at) debounce.set(id, (d = { at: now(), commentAt: at }))
    return now() - d.at >= config.commentDebounceMs
  }

  // --- needs attention ---------------------------------------------------------------------------

  /** Post ONE comment saying what happened and what to do; stop acting until a human comment or status change. */
  async function attend(id: string, what: string, todo: string = DEFAULT_TODO, resumePhase?: RequestPhase, advanceHandled = true, cause: AttentionCause = 'other'): Promise<void> {
    const req = state.get(id)
    if (!req) return
    const e = cache.get(id)
    let resume: RequestPhase = resumePhase ?? (req.phase === 'needs_attention' ? (req.resumePhase ?? 'discussion') : req.phase)
    if (resume === 'releasing' || resume === 'push_pending' || resume === 'done') resume = 'review'
    patch(id, {
      phase: 'needs_attention',
      resumePhase: resume,
      attentionReason: what,
      lastError: what,
      attentionStatus: e?.status ?? null,
      hold: null,
      ...(advanceHandled ? { handledCommentAt: userCommentAt(req, e) } : {}),
    })
    logger.warn(`${id} needs attention: ${what}`)
    causes.set(id, cause)
    act(id, 'needs_attention', attentionDetail(cause))
    await comment(id, `${what}\n\n${todo}`)
  }

  // --- what an admin set in Nooted ----------------------------------------------------------------

  const agentKey = (r: Pick<TrackedRequest, 'origin' | 'projectId'>) => projectKey(r.origin, r.projectId)
  const noteAgent = (p: { origin: string; projectId: string }, agent: AgentSettings | undefined) => void agents.set(agentKey(p), agent ?? null)
  const paused = (r: TrackedRequest) => agents.get(agentKey(r))?.paused === true

  /** The models of a request's turns: Nooted's, over anything a file says. Logs once per value that isn't used. */
  function modelsFor(req: TrackedRequest, settings: RequestSettings): ProjectModels {
    const { models, unused } = chooseModels(agents.get(agentKey(req)), settings.model)
    const noted = `${settings.repo}\0${settings.model}`
    if (unused && !modelNoted.has(noted)) {
      modelNoted.add(noted)
      logger.info(`the model "${settings.model}" in the settings of ${settings.repo} is not used: ${unused}`)
    }
    return models
  }

  // --- OpenCode Go -------------------------------------------------------------------------------

  /** Projects on Go that were said to run on Claude for want of a key. */
  const keyNoted = new Set<string>()
  /** Whether OpenCode refused the key when it was last asked. */
  let goRejected = false

  /** Whether Nooted wants the request's steps on OpenCode Go. */
  const wantsGo = (r: TrackedRequest) => {
    const a = agents.get(agentKey(r))
    return a?.provider === 'opencode_go' && !a.claudeItems?.includes(r.itemId)
  }

  /** The Go key the request's next step uses; null: it runs on Claude, also where Go is wanted but there is no key. */
  function goKeyFor(r: TrackedRequest): string | null {
    if (!wantsGo(r)) return null
    const key = deps.go?.key() ?? null
    if (key) keyNoted.delete(agentKey(r))
    else if (deps.go && !keyNoted.has(agentKey(r))) {
      keyNoted.add(agentKey(r))
      logger.warn(`project ${r.projectId} on ${r.origin} is set to OpenCode Go, but there is no Go key, so it uses Claude; enter one with \`nooted-runner go-key\``)
    }
    return key
  }

  const providerFor = (r: TrackedRequest): AgentProvider => (goKeyFor(r) ? 'opencode_go' : 'claude')

  async function readGoUsage(): Promise<void> {
    const key = deps.go?.key()
    if (!key) return
    const read = await deps.go!.usage(key)
    goRejected = read.kind === 'rejected'
    if (read.kind === 'ok' && read.usage.readAt !== state.state.goUsage?.readAt) state.state.goUsage = read.usage
    else if (read.kind === 'rejected' && state.state.goUsage) delete state.state.goUsage
    else return
    state.save()
  }

  /** What Nooted is told about Go; only a server that names a provider takes it. */
  function goReport(key: string): GoReport | undefined {
    if (!deps.go || agents.get(key)?.provider === undefined) return undefined
    const status = !deps.go.key() ? 'missing' : goRejected ? 'rejected' : 'ok'
    return { key: status, usage: status === 'ok' ? (state.state.goUsage ?? null) : null }
  }

  // --- usage limits ------------------------------------------------------------------------------

  let reportedAt: number | null = null
  let reportedKey = false
  let appliedReading: Usage | null = null
  /** Origins whose limits could not be fetched (warned once until it works again). */
  const syncWarned = new Set<string>()

  /** Keeps the newest figures, whether read or given by an agent turn. */
  async function readUsage(): Promise<void> {
    const reading = await deps.usage?.read()
    // A reading is shared for a while; a turn's newer figures must not be overwritten by it again.
    if (!reading || reading === appliedReading) return
    appliedReading = reading
    state.state.usage = reading
    state.save()
  }

  function noteTurnUsage(windows: UsageWindows): void {
    const known = state.state.usage
    state.state.usage = { readAt: now(), fiveHour: windows.fiveHour ?? known?.fiveHour ?? null, weekly: windows.weekly ?? known?.weekly ?? null }
    state.save()
  }

  const holdNow = (req: TrackedRequest): Hold | null => {
    if (paused(req)) return PAUSED
    // Each plan has its own limits.
    if (providerFor(req) === 'opencode_go') return goHoldFor(state.state.goUsage, now())
    return holdFor(state.state.usage, state.state.usageSettings?.[projectKey(req.origin, req.projectId)] ?? DEFAULT_USAGE_SETTINGS, now())
  }

  /** Sends the figures (`report`) and takes the project's limits and passes. A failure leaves the last ones in force. */
  async function syncUsage(p: { origin: string; projectId: string }, report: boolean): Promise<void> {
    const key = projectKey(p.origin, p.projectId)
    let result: Awaited<ReturnType<OrchestratorNooted['syncUsage']>>
    try {
      result = await deps.nootedFor(p.origin).syncUsage(p.projectId, report ? (state.state.usage ?? 'unknown') : undefined, report ? goReport(key) : undefined)
    } catch (e) {
      if (e instanceof NeedsLoginError || syncWarned.has(p.origin)) return
      syncWarned.add(p.origin)
      logger.warn(`could not get the usage limits from ${p.origin}, using the last ones: ${errMsg(e)}`)
      return
    }
    syncWarned.delete(p.origin)
    const settings = (state.state.usageSettings ??= {})
    const before = settings[key] ?? DEFAULT_USAGE_SETTINGS
    if (before.fiveHourMark !== result.settings.fiveHourMark || before.aheadOfPace !== result.settings.aheadOfPace) {
      settings[key] = result.settings
      state.save()
      // A changed limit applies to what already waits.
      for (const r of state.list()) if (r.hold && projectKey(r.origin, r.projectId) === key) patch(keyOf(r), { hold: { ...r.hold, checkAt: 0 } })
    }
    for (const itemId of result.runAnyway) {
      const id = requestKey(p.origin, itemId)
      const hold = state.get(id)?.hold
      if (!hold || hold.pass || hold.reason === 'paused') continue
      logger.info(`${id}: an admin let it run despite the usage limit`)
      patch(id, { hold: { ...hold, pass: true } })
    }
  }

  function setHold(id: string, hold: Hold): void {
    const before = state.get(id)!.hold
    if (hold.reason === 'paused') {
      // Checked again on every tick, and a pass given earlier is gone.
      patch(id, { hold: { ...hold, checkAt: 0 } })
      if (before?.reason !== hold.reason) logger.info(`${id}: waiting, agent work is paused`)
    } else {
      patch(id, { hold: { ...hold, checkAt: Math.min(now() + HOLD_RECHECK_MS, hold.until + 1000) } })
      if (before?.reason !== hold.reason) logger.info(`${id}: waiting for the ${LIMIT_NAMES[hold.reason]} until ${new Date(hold.until).toISOString()}`)
    }
    actHeld(id, hold)
  }

  /** Records the pause as what holds the step, when work is paused. */
  function heldByPause(id: string): boolean {
    const req = state.get(id)
    if (!req || !paused(req)) return false
    setHold(id, PAUSED)
    return true
  }

  const clearHold = (id: string) => void (state.get(id)?.hold && patch(id, { hold: null }))

  /**
   * Whether an agent step may start now; asked before anything of the step is done. When a pause or a limit holds it, the hold is
   * recorded and the phase and handled comments stay as they are, so the same step is found again later.
   */
  async function mayStart(id: string): Promise<boolean> {
    // Not before Nooted has said whether work is paused.
    if (!agents.has(agentKey(state.get(id)!)) || heldByPause(id)) return false
    if (state.get(id)!.hold?.pass) return true
    if (providerFor(state.get(id)!) === 'opencode_go') await readGoUsage()
    else await readUsage()
    await syncUsage(state.get(id)!, true)
    const req = state.get(id)
    // A poll may have brought a pause while the usage was read.
    if (!req || stopping || heldByPause(id)) return false
    if (req.hold?.pass) return true
    const hold = holdNow(req)
    if (hold) setHold(id, hold)
    else clearHold(id)
    return !hold
  }

  /** While something waits, limits and passes are fetched on every tick; the figures are reported every 5 minutes. */
  async function usageTick(projects: ResolvedProject[]): Promise<void> {
    const waiting = new Map(state.list().filter((r) => r.hold && r.hold.reason !== 'paused' && usable(r.origin)).map((r) => [projectKey(r.origin, r.projectId), r]))
    for (const r of waiting.values()) await syncUsage(r, false)
    // A key that was entered or removed is reported at once.
    const hasKey = !!deps.go?.key()
    // abs: a clock that stepped back must not stop the reports.
    if (reportedAt !== null && hasKey === reportedKey && Math.abs(now() - reportedAt) < USAGE_REPORT_MS) return
    const reachable = projects.filter((p) => usable(p.origin))
    if (!reachable.length) return
    reportedAt = now()
    reportedKey = hasKey
    // Not awaited: reading takes a few seconds, and every step reads for itself.
    track(
      (async () => {
        await readUsage()
        await readGoUsage()
        for (const p of reachable) await syncUsage(p, true)
      })().catch((e) => logger.warn(`reporting usage failed: ${errMsg(e)}`)),
    )
  }

  // --- tool session ------------------------------------------------------------------------------

  function originsFor(id: string): string[] {
    const l = lives.get(id)
    const out: string[] = []
    if (l?.port !== undefined) out.push(`http://127.0.0.1:${l.port}`)
    if (l?.previewUrl) out.push(l.previewUrl)
    return out
  }

  function ensureSession(id: string): SessionHandle {
    const l = live(id)
    if (l.session) return l.session
    const req = state.get(id)!
    l.session = deps.tools.registerSession({
      origin: req.origin,
      itemId: req.itemId,
      projectId: req.projectId,
      client: nc(req),
      previewOrigins: () => originsFor(id),
      model: () => turnModels.get(id),
      onComment: (body) => logger.info(`${id}: agent commented: ${snippet(body)}`),
    })
    return l.session
  }

  // --- preview -----------------------------------------------------------------------------------

  function canSetPreviewUrl(id: string): boolean {
    const req = state.get(id)
    if (!req || req.phase === 'releasing' || req.phase === 'push_pending' || req.phase === 'done') return false
    // Setting the preview URL on an approved request would make Nooted withdraw the approval.
    return cache.get(id)?.approved !== true
  }

  /**
   * cloudflared prints the URL before the tunnel has connected. The URL is published at once with status 'connecting'
   * (so there is a link right away), then a background wait polls until the tunnel answers ('ready') or gives up after 90 s
   * ('unreachable'), after which it goes on at a slower pace and can still say 'ready'. The wait is replaced by a newer URL (tunnel restart) and cancelled by stopProcesses (teardown, shutdown);
   * a stale wait never sets a status on a newer URL.
   */
  function onTunnelUrl(id: string, url: string): void {
    if (!state.get(id)) return
    const l = live(id)
    l.tunnelAbort?.abort()
    const ac = new AbortController()
    l.tunnelAbort = ac
    l.tunnelWaiting = true
    if (!turnBatch.has(id)) act(id, 'starting_preview', ACTIVITY_TEXT.startingPreview)
    l.previewUrl = url
    patch(id, { previewUrl: url })
    const current = () => l.tunnelAbort === ac && !ac.signal.aborted && !stopping && !!state.get(id)
    const setStatus = async (status: 'connecting' | 'ready' | 'unreachable'): Promise<void> => {
      const req = state.get(id)
      if (!req || !canSetPreviewUrl(id)) return
      await nc(req)
        .setPreviewUrl(req.itemId, url, status)
        .catch((e: unknown) => logger.error(`set_preview_url for ${id} failed: ${errMsg(e)}`))
    }
    track(
      (async () => {
        if (!canSetPreviewUrl(id)) logger.info(`${id}: tunnel URL ${url} not published (request is approved or releasing)`)
        else logger.info(`${id}: preview URL ${url} (connecting)`)
        await setStatus('connecting')
        if (!current()) return
        const wait = (pace: { timeoutMs?: number; intervalMs?: number } = {}) =>
          waitForTunnel({
            url,
            signal: ac.signal,
            now,
            ...pace,
            ...(deps.fetch ? { fetch: deps.fetch } : {}),
            ...(deps.sleep ? { sleep: deps.sleep } : {}),
          }).catch(() => 'cancelled' as const)
        const r = await wait()
        if (l.tunnelAbort === ac) l.tunnelWaiting = false
        if (r === 'cancelled' || !current()) return
        if (r === 'timeout') logger.warn(`${id}: tunnel URL did not answer within 90s; marked not responding`)
        await setStatus(r === 'ready' ? 'ready' : 'unreachable')
        if (!running.has(id)) rest(id)
        if (r === 'ready' || !current()) return
        // Not tracked: it may go on for as long as the preview runs, and stopProcesses cancels it.
        void wait({ timeoutMs: Infinity, intervalMs: LATE_PROBE_MS }).then((late) => {
          if (late !== 'ready' || !current()) return
          logger.info(`${id}: preview URL ${url} answers now`)
          return track(setStatus('ready'))
        })
      })().catch((e) => logger.error(`${id}: waiting for the tunnel failed: ${errMsg(e)}`)),
    )
  }

  /** Stops tunnel and dev server (process groups). Never throws. */
  async function stopProcesses(id: string): Promise<void> {
    const l = lives.get(id)
    if (!l) return
    const { tunnel, proc } = l
    l.tunnelAbort?.abort()
    l.tunnelAbort = undefined
    l.tunnelWaiting = false
    l.tunnel = undefined
    l.proc = undefined
    try {
      await tunnel?.close()
    } catch (e) {
      logger.warn(`${id}: closing tunnel failed: ${errMsg(e)}`)
    }
    try {
      await proc?.kill()
    } catch (e) {
      logger.warn(`${id}: killing dev server failed: ${errMsg(e)}`)
    }
  }

  /** Stops the dev server only, for dependencies to be installed again; the tunnel, and so the address, stays. */
  async function stopServer(id: string): Promise<void> {
    const l = lives.get(id)
    const proc = l?.proc
    if (!l || !proc) return
    l.proc = undefined
    try {
      await proc.kill()
    } catch (e) {
      logger.warn(`${id}: killing dev server failed: ${errMsg(e)}`)
    }
  }

  async function runManifestTeardown(id: string, req: TrackedRequest): Promise<void> {
    const p = req.settings
    if (!p || req.slot === null) return
    let manifest: PreviewManifest | null = null
    try {
      manifest = deps.loadManifest(p.repo)
    } catch (e) {
      logger.warn(`${id}: cannot read manifest for teardown: ${errMsg(e)}`)
    }
    if (!manifest?.teardown) return
    const l = live(id)
    const port = l.port ?? deps.slots.portFor(req.slot)
    const previewHost = previewHostFor(state, deps.previewDomain, id)
    const env = isolationEnv({ slot: req.slot, port, itemId: req.itemId, manifestEnv: manifest.env, previewHost })
    const cwd = req.worktreePath && pathExists(req.worktreePath) ? req.worktreePath : p.repo
    try {
      const r = await deps.preview.runStep(manifest.teardown, cwd, commandEnv(env), rlog(req, 'preview'), STEP_TIMEOUT_MS)
      if (r.code !== 0) logger.warn(`${id}: manifest teardown exited ${r.code}`)
    } catch (e) {
      logger.warn(`${id}: manifest teardown failed: ${errMsg(e)}`)
    }
  }

  /** A preview step failed: stop everything, clean up, give the slot back (after teardown), and ask for help. */
  async function failPreview(id: string, message: string, ranSetup: boolean, cause: AttentionCause = 'preview_failed'): Promise<PreviewOutcome> {
    await stopProcesses(id)
    const req = state.get(id)!
    if (ranSetup) await runManifestTeardown(id, req)
    if (req.slot !== null) deps.slots.release(req.slot)
    const l = live(id)
    l.port = undefined
    l.env = undefined
    l.previewUrl = null
    patch(id, { slot: null, previewUrl: null })
    await attend(id, message, 'Fix the cause (the request log has the output), then comment here or change the status to try again.', undefined, true, cause)
    return 'failed'
  }

  /** requires -> install -> setup -> start -> ready -> tunnel. Idempotent when the preview is already up. */
  async function startPreview(id: string, opts: { fresh: boolean }): Promise<PreviewOutcome> {
    const l = live(id)
    if (l.proc) return 'ok'
    if (stopping) return 'wait'
    const req = state.get(id)!
    const p = req.settings
    if (!p || !req.worktreePath) {
      await attend(id, 'The request has no worktree or its project is no longer configured.')
      return 'failed'
    }
    let manifest: PreviewManifest | null
    try {
      manifest = deps.loadManifest(p.repo)
    } catch (e) {
      await attend(id, `The preview manifest is invalid: ${errMsg(e)}`, 'Fix .nooted/preview.yml in the main checkout, then comment here.', undefined, true, 'manifest')
      return 'failed'
    }
    if (!manifest) {
      await attend(
        id,
        `${p.repo} has no .nooted/preview.yml, so no preview can be started.`,
        'Run `nooted-runner init` for this project (or write the manifest), commit it, then comment here.',
        undefined,
        true,
        'manifest',
      )
      return 'failed'
    }

    let slot = req.slot
    let port: number
    if (slot === null) {
      try {
        const a = deps.slots.allocate()
        slot = a.slot
        port = a.port
      } catch (e) {
        if (e instanceof SlotsExhaustedError) {
          logger.info(`${id}: waiting for a free preview slot`)
          return 'wait'
        }
        throw e
      }
      patch(id, { slot })
    } else {
      if (!deps.slots.inUse().includes(slot)) deps.slots.reserve(slot)
      port = deps.slots.portFor(slot)
    }
    act(id, 'starting_preview', ACTIVITY_TEXT.startingPreview)
    // Chosen before anything runs, so that every preview command can be told.
    const previewHost = previewHostFor(state, deps.previewDomain, id)
    const env = isolationEnv({ slot, port, itemId: req.itemId, manifestEnv: manifest.env, previewHost })
    const procEnv = commandEnv(env)
    const cwd = req.worktreePath
    const sink = rlog(req, 'preview')
    l.port = port
    l.env = env

    if (manifest.requires?.length) {
      const failed = await deps.preview.runChecks(manifest.requires, cwd, procEnv)
      if (failed.length) {
        const detail = failed.map((f) => describeFailedCheck({ ...f, output: tailLines(f.output, 10) })).join('\n')
        return failPreview(id, `A required service check failed. The preview was not started.\n\n${detail}`, false, 'service_check')
      }
    }
    let ranSetup = false
    const step = async (name: string, cmd: string | undefined): Promise<string | null> => {
      if (!cmd) return null
      const r = await deps.preview.runStep(cmd, cwd, procEnv, sink, STEP_TIMEOUT_MS)
      if (r.timedOut) return `The ${name} step timed out`
      if (r.code !== 0) return `The ${name} step failed (exit code ${r.code})`
      return null
    }
    try {
      // Not while a merge is open: its files may hold conflict markers.
      const merged = req.needsInstall === true && !req.conflictPaths
      if (opts.fresh || merged) {
        const f = await step('install', manifest.install)
        if (f) return failPreview(id, f, false)
      }
      ranSetup = true
      const f = await step('setup', manifest.setup)
      if (f) return failPreview(id, f, true)
      if (merged) patch(id, { needsInstall: false })
    } catch (e) {
      return failPreview(id, `The preview could not run its steps: ${errMsg(e)}`, ranSetup)
    }
    let proc: RunningProcess
    try {
      proc = deps.preview.startServer(manifest.start, cwd, procEnv, sink)
      l.proc = proc
      await deps.preview.waitReady({
        port,
        path: manifest.ready.path,
        timeoutSeconds: manifest.ready.timeoutSeconds,
        process: proc,
        sleep,
        now,
      })
    } catch (e) {
      return failPreview(id, `The preview did not start: ${errMsg(e)}`, true)
    }
    // A tunnel that stayed up through a restart of the server keeps its address.
    l.tunnel ??= deps.tunnels.open({
      port,
      ...(previewHost ? { host: previewHost } : {}),
      logSink: rlog(req, 'tunnel'),
      onUrl: (url) => onTunnelUrl(id, url),
    })
    return 'ok'
  }

  // --- settings ----------------------------------------------------------------------------------

  /** Comment (once per request until it resolves again) that the repo's settings stopped resolving; the request goes on with its snapshot. */
  function warnSettings(id: string, reason: string): void {
    if (settingsWarned.has(id)) return
    settingsWarned.add(id)
    logger.warn(`${id}: ${reason}; continuing with the settings this request started with`)
    track(
      comment(
        id,
        `The runner can no longer use this repository's settings (${reason}). I am continuing with the settings this request started with and will not start new requests for the repository until it is fixed.`,
      ),
    )
  }

  /**
   * Re-reads the committed settings of the request's repo and updates its snapshot. Called when a new phase starts
   * (triage/discussion turn, implementation, release), so a released settings change applies from the next phase on
   * and never mid-turn. When the settings no longer resolve the snapshot is kept (see warnSettings).
   */
  async function refreshSettings(id: string): Promise<void> {
    const req = state.get(id)
    if (!req) return
    const repo = req.settings?.repo ?? deps.projects.projectFor(req.origin, req.projectId)?.repo
    if (!repo) return
    let r: Awaited<ReturnType<typeof deps.projects.resolveForRepo>>
    try {
      r = await deps.projects.resolveForRepo(repo, req.projectId)
    } catch (e) {
      logger.warn(`${id}: could not re-read the repository settings: ${errMsg(e)}`)
      return
    }
    if (!r.ok) return warnSettings(id, r.skip.reason)
    if (!sameOrigin(r.project.origin, req.origin)) return warnSettings(id, `the repository now uses ${r.project.origin}, not ${req.origin}`)
    settingsWarned.delete(id)
    const next = settingsOf(r.project)
    if (JSON.stringify(next) !== JSON.stringify(req.settings)) patch(id, { settings: next })
  }

  // --- agent turns -------------------------------------------------------------------------------

  async function runAgent(id: string, phase: Phase, conflicts: string[] = []): Promise<TurnOutcome> {
    let req = state.get(id)!
    const p = req.settings
    if (!p) {
      await attend(id, 'This request has no resolved project settings (its project is no longer configured).')
      return { ok: false }
    }
    const handle = ensureSession(id)
    const l = live(id)
    const limit = p.costLimitUsd
    // The amounts are for the runner's owner: they go to the log, never to the request.
    if (req.costUsd >= limit) {
      logger.warn(`${id}: the agent has spent $${req.costUsd.toFixed(2)}, which reaches the limit of $${limit.toFixed(2)}`)
      await attend(
        id,
        'I stopped working on this request: the agent has used what one request may use.',
        'Raise costLimitUsd in the project settings (.nooted/runner.yml on the default branch; the global maxCostLimitUsd still caps it) and comment here to continue, or take over by hand.',
        undefined,
        true,
        'cost_limit',
      )
      return { ok: false }
    }
    const e = cache.get(id)
    const batchAt = userCommentAt(req, e)
    const before = handle.commentCount()
    const goKey = goKeyFor(req)
    const provider: AgentProvider = goKey ? 'opencode_go' : 'claude'
    // A session can only be resumed where it was started.
    if (req.sessionStarted && (req.sessionProvider ?? 'claude') !== provider) {
      logger.info(`${id}: now on ${goKey ? 'OpenCode Go' : 'Claude'}, so the agent starts a new session`)
      req = patch(id, { sessionId: newSessionId(), sessionStarted: false, sessionReplaced: true })
    }
    req = patch(id, { sessionProvider: provider })
    const isFirstTurn = phase === 'implementing' ? req.reviewedSha === null : !req.sessionStarted
    const agent = agents.get(agentKey(req))
    const claudeModels = modelsFor(req, p)
    const input: TurnInput = {
      phase,
      cwd: req.worktreePath!,
      sessionId: req.sessionId,
      resume: req.sessionStarted === true,
      prompt: turnPrompt({ phase, newCommentCount: 1, isFirstTurn, conflicts, takenOver: !req.sessionStarted && req.sessionReplaced === true }),
      appendSystemPrompt: systemPrompt({
        phase,
        guidance: deps.loadGuidance(p.repo),
        worktreePath: req.worktreePath!,
        port: l.port ?? null,
        previewUrl: req.previewUrl,
      }),
      toolUrl: handle.url,
      timeoutMs: phase === 'implementing' ? config.turnTimeoutMs : config.triageTimeoutMs,
      logTo: rlog(req, 'agent'),
      env: l.env ?? { NOOTED_ITEM: req.itemId },
      models: goKey
        ? { triageModel: agent?.goTriageModel ?? DEFAULT_GO_MODELS.goTriageModel, workModel: agent?.goWorkModel ?? DEFAULT_GO_MODELS.goWorkModel }
        : claudeModels,
      ...(goKey ? { go: { key: goKey, configDir: deps.go!.configDir } } : {}),
      budgetUsd: limit - req.costUsd,
    }
    const { model } = modelSetup(phase, input.models)
    if (model) turnModels.set(id, model)
    else turnModels.delete(id)
    clearHold(id)
    turnBatch.set(id, batchAt)
    if (phase === 'implementing') act(id, 'implementing', ACTIVITY_TEXT.implementing)
    else act(id, 'thinking', phase === 'triage' ? ACTIVITY_TEXT.triage : ACTIVITY_TEXT.discussion)
    let res: Awaited<ReturnType<typeof deps.agent.runTurn>>
    try {
      res = await deps.agent.runTurn(input)
      // One fresh look: the last poll may predate a human comment made near the end of the turn.
      try {
        const cached = cache.get(id)
        const page = await nc(req).listChangesAll(req.projectId, { since: Math.max(0, (cached?.updatedAt ?? 0) - 1) })
        noteAgent(req, page.agent)
        const fresh = page.entries.find((x) => x.id === req.itemId)
        if (fresh) {
          noteDuringTurn(id, fresh)
          cache.set(id, fresh)
        }
      } catch (err) {
        // A NeedsLoginError already marked the origin (the client registry's guard); the turn's result still counts.
        logger.warn(`${id}: refresh after turn failed: ${errMsg(err)}`)
      }
    } finally {
      turnBatch.delete(id)
    }
    if (res.usage) noteTurnUsage(res.usage)
    const costUsd = req.costUsd + res.costUsd
    if (res.ok) {
      patch(id, { costUsd, sessionStarted: true, ...(stopping ? {} : { handledCommentAt: batchAt }) })
      if (stopping) return { ok: false }
      return { ok: true, text: res.text, silent: handle.commentCount() === before }
    }
    // A failed first turn that spent money or timed out probably created the session; a clean error did not.
    const started = req.sessionStarted === true || res.costUsd > 0 || res.reason === 'timeout' || res.reason === 'budget'
    patch(id, { costUsd, sessionStarted: started, handledCommentAt: batchAt })
    if (stopping) return { ok: false }
    const cause: AttentionCause = res.reason === 'timeout' ? 'agent_timeout' : res.reason === 'budget' ? 'cost_limit' : 'agent_failed'
    const what =
      res.reason === 'timeout'
        ? `The agent turn timed out: ${res.message}.`
        : res.reason === 'budget'
          ? 'The agent turn stopped because it used what one request may use.'
          : `The agent turn failed: ${res.message}.`
    if (res.reason === 'budget') logger.warn(`${id}: the turn used what was left of $${limit.toFixed(2)}: ${res.message}`)
    await attend(id, what, 'Comment here to retry (the same agent session is resumed), or change the status of the request.', undefined, false, cause)
    return { ok: false }
  }

  /** Triage or discussion turn: read-only, replies by comment, silent-turn fallback. */
  async function discussionTurn(id: string): Promise<void> {
    if (!(await mayStart(id))) return
    await refreshSettings(id)
    if (heldByPause(id)) return
    const req = state.get(id)!
    const phase: Phase = req.phase === 'triage' ? 'triage' : 'discussion'
    const out = await runAgent(id, phase)
    if (!out.ok) return
    if (out.silent) {
      if (out.text.trim()) await comment(id, out.text.trim())
      else logger.warn(`${id}: the agent ended its turn with neither a comment nor a final message`)
    }
    patch(id, { phase: 'discussion' })
  }

  // --- keeping up with the default branch ----------------------------------------------------------

  /** Puts a branch that a release squashed but did not push back to what it was. */
  async function restoreSquashed(id: string): Promise<void> {
    const req = state.get(id)!
    if (!req.preMergeTip || !req.worktreePath) return
    if (await deps.git.restoreBranch({ cwd: req.worktreePath, sha: req.preMergeTip })) patch(id, { preMergeTip: null })
    else logger.warn(`${id}: the branch was not put back on ${req.preMergeTip.slice(0, 7)}: the worktree has uncommitted changes`)
  }

  /**
   * Brings the default branch into the request's branch before a round, or takes up a merge left open. A failure to
   * update the default branch does not stop the round. null when the round must not run (it then needs attention).
   */
  async function bringMainIn(id: string): Promise<Synced | null> {
    const req = state.get(id)!
    const p = req.settings
    const cwd = req.worktreePath
    if (!p || !cwd) return { conflicts: [], note: null } // startPreview says what is wrong
    await restoreSquashed(id)
    if (await deps.git.mergeInProgress(cwd)) {
      // git forgets which files conflicted once they are added, so what was recorded counts as well.
      const conflicts = [...new Set([...(req.conflictPaths ?? []), ...(await deps.git.unmergedPaths(cwd))])]
      patch(id, { conflictPaths: conflicts })
      return { conflicts, note: null }
    }
    if (req.conflictPaths) patch(id, { conflictPaths: null })
    const prep = await lock.run(p.repo, () => deps.worktrees.prepareRepo({ repo: p.repo, remote: p.remote }))
    if (!prep.ok) return { conflicts: [], note: `The default branch was not brought in: ${prep.reason}.` }
    const branch = prep.defaultBranch
    const short = req.itemId.slice(0, 8)
    const before = req.needsInstall === true
    const result = await deps.git.bringIn({
      cwd,
      ref: `refs/heads/${branch}`,
      message: `Merge ${branch} into ${req.branch ?? 'the branch'}`,
      leftovers: `Nooted request ${short}: work from an earlier turn`,
      leaveConflict: true,
      // Recorded first, so that a runner killed during the merge still knows.
      before: (conflicts) => void patch(id, { needsInstall: true, ...(conflicts.length ? { conflictPaths: conflicts } : {}) }),
    })
    if (result.kind === 'none') return { conflicts: [], note: null }
    if (result.kind === 'merged') {
      const n = result.commits
      return { conflicts: [], note: `Brought in ${n} commit${n === 1 ? '' : 's'} from \`${branch}\`.` }
    }
    const hits = matchesProtected(result.paths, p.protectedPaths)
    if (hits.length) {
      await deps.git.abortMerge(cwd)
      patch(id, { conflictPaths: null, needsInstall: before })
      await attend(
        id,
        `\`${branch}\` conflicts with this change in protected files (${hits.join(', ')}), which the agent may not resolve. The worktree is as it was before the merge.`,
        'Merge this change outside the runner, or dismiss the request.',
      )
      return null
    }
    patch(id, { conflictPaths: result.paths })
    return { conflicts: result.paths, note: null }
  }

  // --- implementation ----------------------------------------------------------------------------

  /** After an implementing turn: commit, record the reviewed commit, make sure the thread shows the SHA. */
  async function reviewAfterTurn(id: string, out: TurnOk, synced: Synced): Promise<void> {
    const req = state.get(id)!
    const cwd = req.worktreePath!
    let snap: { sha: string; committed: boolean }
    try {
      if (await deps.git.mergeInProgress(cwd)) {
        const files = [...new Set([...(req.conflictPaths ?? []), ...(await deps.git.unmergedPaths(cwd))])]
        const unresolved = await deps.git.unresolvedPaths(cwd, files)
        if (unresolved.length) {
          await attend(
            id,
            `The conflict with the default branch is not resolved: ${unresolved.join(', ')} still has conflict markers. Nothing was committed, and the merge is still open.`,
            'Comment here and I will continue with the same merge.',
          )
          return
        }
      }
      snap = await deps.git.snapshotCommit({ cwd, message: `Nooted request ${req.itemId.slice(0, 8)}: changes from the agent` })
    } catch (e) {
      await attend(id, `Could not commit the agent's changes: ${errMsg(e)}`)
      return
    }
    const resolved = state.get(id)!.conflictPaths ?? []
    patch(id, { phase: 'review', reviewedSha: snap.sha, simulatedRelease: false, conflictPaths: null })
    const short = snap.sha.slice(0, 7)
    const conflictLine = `The default branch conflicted with this change in ${resolved.join(', ')}. The conflicts were resolved in this round; please check those files.`
    // After a conflict, install and the preview follow the merge only now.
    if (resolved.length) {
      if (state.get(id)!.needsInstall) await stopServer(id)
      if ((await startPreview(id, { fresh: false })) === 'failed') {
        // Still to be said: the resolution can be approved.
        await comment(id, `${conflictLine} The resolution is commit \`${short}\`.`)
        return
      }
    }
    // The agent cannot know a SHA the runner creates after its turn, so its comments never carry it: always close with a call to action.
    const next = 'Check the preview link, then press Approve to release it, or comment to ask for changes.'
    const closing = [
      snap.committed ? `Ready for your review: commit \`${short}\`. ${next}` : `No new changes were made in this round (commit \`${short}\`). ${next}`,
      ...(synced.note ? [synced.note] : []),
      ...(resolved.length ? [conflictLine] : []),
    ].join('\n\n')
    const body = out.silent && out.text.trim() ? `${out.text.trim()}\n\n${closing}` : closing
    await comment(id, body)
  }

  async function implementJob(id: string, opts: { fresh: boolean }): Promise<void> {
    if (!(await mayStart(id))) return
    const before = state.get(id)!.phase
    patch(id, { phase: 'implementing' })
    await refreshSettings(id)
    const synced = await bringMainIn(id)
    if (!synced) return
    // With a merge open the running server is left alone, and none is started on files with conflict markers.
    if (!synced.conflicts.length) {
      if (state.get(id)!.needsInstall) await stopServer(id)
      if ((await startPreview(id, opts)) !== 'ok') return
    }
    // Paused while the preview was started: the request goes back, so that an approval still releases it. With a
    // merge open it stays, for the conflicts to be resolved first.
    if (paused(state.get(id)!)) {
      if (!synced.conflicts.length) patch(id, { phase: before })
      heldByPause(id)
      return
    }
    const out = await runAgent(id, 'implementing', synced.conflicts)
    if (!out.ok) return
    await reviewAfterTurn(id, out, synced)
  }

  // --- release -----------------------------------------------------------------------------------

  /**
   * Tells Nooted about a release: the merge commit first, then Done. What it does not take stays recorded, for the
   * retry. A request that is gone has nothing left to be told. True when there is nothing left to retry.
   */
  async function reportRelease(id: string, setDone = true): Promise<boolean> {
    const req = state.get(id)!
    try {
      if (req.unreportedMerge) {
        await nc(req).recordMerge(req.itemId, req.unreportedMerge)
        patch(id, { unreportedMerge: null })
      }
      if (setDone) await nc(req).setStatus(req.itemId, 'done')
      return true
    } catch (e) {
      if (e instanceof NootedToolError && e.message === 'Not found.') {
        logger.warn(`${id}: the request is gone from Nooted, so its release is not reported`)
        patch(id, { unreportedMerge: null })
        return true
      }
      logger.error(`${id}: could not report the release or mark done: ${errMsg(e)}`)
      return false
    }
  }

  async function releaseJob(id: string, resumePush: boolean): Promise<void> {
    // A round that was waiting gives way to the approval.
    patch(id, { phase: resumePush ? 'push_pending' : 'releasing', hold: null })
    const releasingText = !resumePush && deps.dryRun === true ? ACTIVITY_TEXT.releasingDryRun : ACTIVITY_TEXT.releasing
    act(id, 'releasing', releasingText)
    if (!resumePush) await refreshSettings(id)
    let outcome: ReleaseOutcome
    let stopped = false
    try {
      outcome = await deps.release(state.get(id)!, {
        dryRun: resumePush ? false : deps.dryRun === true,
        ...(resumePush ? { resumePush: true } : {}),
        stopServer: () => {
          stopped = true
          return stopServer(id)
        },
        onStage: (stage) => (stage === 'testing' ? act(id, 'testing', ACTIVITY_TEXT.testing) : act(id, 'releasing', releasingText)),
      })
    } catch (e) {
      await attend(id, `The release failed unexpectedly: ${errMsg(e)}`, DEFAULT_TODO, 'review')
      return
    }
    logger.info(`${id}: release ${outcome.kind}: ${snippet(outcome.message)}`)
    switch (outcome.kind) {
      case 'released': {
        // Recorded before anything is sent, so that a runner killed from here on still reports it.
        patch(id, { phase: 'done', unreportedMerge: outcome.commit, attentionReason: 'set_done_pending' })
        const statusOk = await reportRelease(id)
        await comment(id, `Released. ${outcome.message}\n\nCommit \`${outcome.commit.slice(0, 7)}\` is on the default branch.`)
        patch(id, { attentionReason: statusOk ? null : 'set_done_pending' })
        await teardown(id, 'released')
        return
      }
      case 'dry_run':
        patch(id, { phase: 'review', simulatedRelease: true })
        await comment(id, `Dry run (nothing merged or pushed): ${outcome.message}`)
        // Otherwise nothing starts it again while the request stays approved.
        if (stopped) await startPreview(id, { fresh: false })
        return
      case 'conflict': {
        patch(id, { phase: 'implementing' })
        const req = state.get(id)!
        await comment(
          id,
          `Not released: the approval no longer holds, because the default branch conflicts with this change in ${outcome.paths.join(', ') || 'some files'}. I will resolve the conflicts; try the result and approve again after that.`,
        )
        try {
          await nc(req).setStatus(req.itemId, 'in_progress')
        } catch (e) {
          await attend(id, `Could not set the request back to In progress: ${errMsg(e)}`, DEFAULT_TODO, 'implementing')
          return
        }
        // Until the next poll; a round that needs attention must not take the old status for a later change of it.
        const entry = cache.get(id)
        if (entry) cache.set(id, { ...entry, status: 'in_progress', approved: false })
        await implementJob(id, { fresh: false })
        return
      }
      case 'gate_failed':
        patch(id, { phase: 'review' })
        await comment(id, `Not released: ${outcome.message}\n\nThe request is back In progress. Approve again after it is fixed.`)
        try {
          await nc(state.get(id)!).setStatus(state.get(id)!.itemId, 'in_progress')
        } catch (e) {
          await attend(id, `Could not set the request back to In progress: ${errMsg(e)}`, DEFAULT_TODO, 'review')
        }
        return
      case 'needs_attention':
        await attend(id, outcome.message, DEFAULT_TODO, 'review', true, releaseCause(outcome.message))
        return
      case 'push_pending':
        patch(id, { phase: 'push_pending' })
        nextPushAt.set(id, now() + PUSH_RETRY_MS)
        logger.warn(`${id}: push pending: ${outcome.message}`)
        return
    }
  }

  // --- teardown ----------------------------------------------------------------------------------

  async function teardown(id: string, kind: 'done' | 'dismissed' | 'released'): Promise<void> {
    const req = state.get(id)
    if (!req) return
    activity.clear(id)
    causes.delete(id)
    earlyApprovals.delete(id)
    const l = live(id)
    await stopProcesses(id)
    if (!l.tornDown) {
      await runManifestTeardown(id, req)
      l.tornDown = true
    }
    l.session?.unregister()
    l.session = undefined
    const p = req.settings
    let saved = savedWork.get(id)
    if (p && req.branch && kind !== 'released' && !saved) {
      try {
        saved = await deps.git.saveWork({
          repo: p.repo,
          worktree: req.worktreePath ?? '',
          branch: req.branch,
          kind,
          id: req.itemId,
          exists: pathExists,
          now,
        })
        savedWork.set(id, saved)
      } catch (e) {
        // Never delete work that could not be saved: keep the request tracked; the next tick retries the whole teardown.
        if (!saveWarned.has(id)) {
          saveWarned.add(id)
          logger.warn(`${id}: could not save work before cleanup, keeping the worktree and branch (will retry): ${errMsg(e)}`)
        }
        return
      }
    }
    if (p && req.branch) {
      // Throws on failure: the request stays tracked and the next tick retries (the slot stays reserved meanwhile).
      await deps.worktrees.remove({ repo: p.repo, branch: req.branch, force: true, keepBranch: kind === 'done' })
    }
    if (req.slot !== null) deps.slots.release(req.slot)
    if (saved?.saved) {
      await comment(
        id,
        `Work in progress was saved before cleanup: commit \`${saved.sha.slice(0, 7)}\`. To restore it, run: git branch <branch-name> ${saved.ref}`,
      )
      logger.info(`${id}: saved work in ${saved.ref} (${saved.sha.slice(0, 7)})`)
    }
    savedWork.delete(id)
    saveWarned.delete(id)
    lives.delete(id)
    debounce.delete(id)
    nextPushAt.delete(id)
    // What Nooted has not taken is retried after this.
    const keepTombstone = req.phase === 'done' && (req.attentionReason === 'set_done_pending' || !!state.get(id)!.unreportedMerge)
    if (keepTombstone) patch(id, { worktreePath: null, branch: null, slot: null, previewUrl: null })
    else {
      state.remove(id)
      state.save()
    }
    logger.info(`${id}: torn down (${kind})`)
  }

  // --- decisions ---------------------------------------------------------------------------------

  /** Requests approved before any change was reviewed: true once the status is back to New (cleared when the entry no longer shows approved). */
  const earlyApprovals = new Map<string, boolean>()
  const EARLY_APPROVAL_COMMENT =
    'This request was approved before the change was made and reviewed, so there is nothing to release yet. I have moved it back to New. To start the work, set it to In progress.'

  /** Approved in triage/discussion: nothing to release. Back to New (never In progress, which is the go-ahead), then say so once. */
  async function resetEarlyApproval(id: string): Promise<void> {
    const req = state.get(id)
    if (!req || earlyApprovals.get(id)) return
    try {
      await nc(req).setStatus(req.itemId, 'new')
    } catch (e) {
      if (e instanceof NeedsLoginError) throw e
      logger.warn(`${id}: could not move the early-approved request back to new (will retry): ${errMsg(e)}`)
      return
    }
    earlyApprovals.set(id, true)
    logger.info(`${id}: approved before any change was reviewed; moved back to new`)
    // After the status change: an agent comment on an approved request would otherwise withdraw the approval to In progress.
    await comment(id, EARLY_APPROVAL_COMMENT)
  }

  /** Whether there is a step for the agent to take, held or not. */
  function agentStepDue(req: TrackedRequest, e: ChangeEntry): boolean {
    switch (req.phase) {
      case 'triage':
      case 'implementing':
        return true
      case 'discussion':
        return e.status === 'in_progress' || newComment(req, e)
      case 'review':
        return !e.approved && newComment(req, e)
      default:
        return false
    }
  }

  /** False while a held step is not to be checked again yet. */
  const ready = (req: TrackedRequest) =>
    paused(req) ? req.hold?.reason !== 'paused' : !req.hold || req.hold.pass === true || now() >= req.hold.checkAt || otherPlan(req)
  /** Held by a limit of the plan that the request no longer runs on. */
  const otherPlan = (req: TrackedRequest) => !!req.hold && req.hold.reason !== 'paused' && isGoReason(req.hold.reason) !== (providerFor(req) === 'opencode_go')

  function decide(id: string): Action | null {
    const req = state.get(id)
    const e = cache.get(id)
    if (req?.hold && e && (ended(e.status) || !agentStepDue(req, e))) clearHold(id)
    const next = decideCore(id)
    if (!req || stopping || !e) return next
    if (!e.approved) {
      earlyApprovals.delete(id)
      return next
    }
    if (ended(e.status) || (req.phase !== 'triage' && req.phase !== 'discussion')) return next
    if (earlyApprovals.get(id)) return next
    return async () => {
      await resetEarlyApproval(id)
      if (earlyApprovals.get(id) && next) await next()
    }
  }

  function decideCore(id: string): Action | null {
    const req = state.get(id)
    if (!req || stopping) return null
    const e = cache.get(id)

    if (req.phase === 'done') {
      // A runner killed between the release and the clean-up: the worktree is still there.
      if (req.worktreePath) return () => teardown(id, 'released')
      // Done already (by hand, or before the runner stopped) says nothing about the merge commit.
      if (e && ended(e.status) && !(req.unreportedMerge && e.status === 'done')) {
        activity.clear(id)
        state.remove(id)
        state.save()
        return null
      }
      if ((req.unreportedMerge || req.attentionReason === 'set_done_pending') && (nextPushAt.get(id) ?? 0) <= now()) {
        return async () => {
          nextPushAt.set(id, now() + PUSH_RETRY_MS)
          if (await reportRelease(id, e?.status !== 'done')) patch(id, { attentionReason: null })
        }
      }
      return null
    }
    if (!e) return null

    if (ended(e.status)) {
      if (!req.worktreePath && !req.branch) {
        // Never got a worktree (queued): nothing to tear down.
        return async () => {
          await teardown(id, e.status === 'dismissed' ? 'dismissed' : 'done')
        }
      }
      return () => teardown(id, e.status === 'dismissed' ? 'dismissed' : 'done')
    }
    if (req.phase === 'needs_attention') {
      const resumed = newComment(req, e) || (req.attentionStatus != null && e.status !== req.attentionStatus)
      if (!resumed) return null
      let phase: RequestPhase = req.resumePhase ?? 'discussion'
      if ((phase === 'implementing' || phase === 'review') && e.status === 'new') phase = 'discussion'
      patch(id, { phase, resumePhase: null, attentionReason: null, attentionStatus: null })
      debounce.delete(id)
      return decideCore(id)
    }
    if (!req.worktreePath) return null // queued or waiting for a clean repo: handled by the start queue

    switch (req.phase) {
      case 'triage':
      case 'discussion': {
        if (!ready(req)) return null
        // The ONLY go-ahead: a human set the status to In progress. Comment text never starts anything.
        if (e.status === 'in_progress') return () => implementJob(id, { fresh: true })
        if (req.phase === 'triage') return () => discussionTurn(id)
        if (newComment(req, e) && settled(id, e)) return () => discussionTurn(id)
        return null
      }
      case 'implementing':
        if (ready(req)) return () => implementJob(id, { fresh: !live(id).proc })
        // A reviewed change stays up to be tried while its next round waits.
        if (req.reviewedSha === null || req.conflictPaths || live(id).proc) return null
        return async () => {
          await startPreview(id, { fresh: false })
        }
      case 'review': {
        if (e.approved) {
          if (req.simulatedRelease) return null
          return () => releaseJob(id, false)
        }
        if (req.simulatedRelease) patch(id, { simulatedRelease: false })
        if (newComment(req, e) && settled(id, e) && ready(req)) {
          return () => implementJob(id, { fresh: false })
        }
        if (!live(id).proc) {
          return async () => {
            await startPreview(id, { fresh: false })
          }
        }
        return null
      }
      case 'releasing':
        // Only seen after a restart (a running release is a job).
        if (e.approved) return () => releaseJob(id, false)
        patch(id, { phase: 'review' })
        return null
      case 'push_pending':
        if ((nextPushAt.get(id) ?? 0) > now()) return null
        return () => releaseJob(id, true)
      default:
        return null
    }
  }

  function spawnJob(id: string, action: Action): void {
    if (running.has(id)) return
    const p: Promise<void> = (async () => {
      try {
        await action()
      } catch (e) {
        if (e instanceof NeedsLoginError) {
          // The origin is marked (client registry); the request stays as it is until it works again.
          logger.warn(`${id}: ${e.message}`)
          return
        }
        logger.error(`${id}: job failed: ${errMsg(e)}`)
        if (!stopping && state.get(id) && state.get(id)!.phase !== 'needs_attention') {
          await attend(id, `The runner hit an unexpected error: ${errMsg(e)}`).catch(() => {})
        }
      } finally {
        rest(id)
      }
    })()
    const tracked = p.finally(() => void running.delete(id)).catch(() => {})
    running.set(id, tracked)
  }

  // --- starting requests (worktree, queue) -------------------------------------------------------

  async function startWorktree(id: string): Promise<void> {
    const req = state.get(id)!
    const fail = async (reason: string) => {
      nextPrepareAt.set(id, now() + PREPARE_RETRY_MS)
      // Comment once per distinct reason; keep retrying quietly.
      if (state.get(id)!.lastError !== reason) {
        patch(id, { lastError: reason })
        await comment(id, `I cannot start on this request yet: ${reason}\n\nI will retry automatically once the repository is fixed.`)
      }
    }
    // Settings are re-read from the committed default branch when a request starts; a repo that no longer resolves starts nothing.
    const repo = req.settings?.repo ?? deps.projects.projectFor(req.origin, req.projectId)?.repo
    if (!repo) return fail('its project is no longer configured')
    const resolved = await deps.projects.resolveForRepo(repo, req.projectId)
    if (!resolved.ok) return fail(resolved.skip.reason)
    if (!sameOrigin(resolved.project.origin, req.origin)) {
      return fail(`the repository now uses ${resolved.project.origin}, but this request is on ${req.origin}`)
    }
    const p = settingsOf(resolved.project)
    patch(id, { settings: p })
    // One hold of the lock, so no update or release moves the default branch between the check and the worktree.
    const made = await lock.run(p.repo, async () => {
      const prep = await deps.worktrees.prepareRepo({ repo: p.repo, remote: p.remote })
      if (!prep.ok) return { ok: false as const, reason: prep.reason }
      try {
        const branch = await deps.worktrees.uniqueBranch({ repo: p.repo, branch: branchFor(req.itemId) })
        const { path } = await deps.worktrees.create({ repo: p.repo, branch })
        return { ok: true as const, branch, path }
      } catch (e) {
        return { ok: false as const, reason: `creating the worktree failed: ${errMsg(e)}` }
      }
    })
    if (!made.ok) return fail(made.reason)
    const { branch, path } = made
    patch(id, {
      branch,
      worktreePath: path,
      lastError: null,
      ...(req.sessionStarted ? { sessionId: newSessionId(), sessionStarted: false } : {}),
    })
    nextPrepareAt.delete(id)
    ensureSession(id)
    // Continue straight into triage (or implementation when it is already In progress).
    const next = decide(id)
    if (next) await next()
  }

  function startQueue(): void {
    const all = state.list().filter((r) => r.phase !== 'done')
    const placed = all.filter((r) => !untrusted(r.origin) && (r.worktreePath !== null || starting.has(keyOf(r))))
    let active = placed.length
    const held = placed.filter((r) => r.hold && !r.hold.pass).length
    const queued = all
      .filter((r) => r.phase === 'triage' && r.worktreePath === null && !running.has(keyOf(r)))
      .sort((a, b) => a.createdAt - b.createdAt || (keyOf(a) < keyOf(b) ? -1 : 1))
    for (const r of queued) {
      const id = keyOf(r)
      const e = cache.get(id)
      if (e && ended(e.status)) {
        activity.clear(id)
        state.remove(id)
        state.save()
        continue
      }
      if (!usable(r.origin)) continue
      // A request let run anyway does not wait behind those that are held.
      const pass = r.hold?.pass === true
      if (active - (pass ? held : 0) >= config.maxActive) {
        // Without a place it is queued, or, while a limit holds, waiting for that.
        if (!pass) {
          const hold = holdNow(r)
          if (hold) setHold(id, hold)
          else clearHold(id)
        }
        continue
      }
      if ((nextPrepareAt.get(id) ?? 0) > now()) continue
      active++
      starting.add(id)
      spawnJob(id, async () => {
        try {
          await startWorktree(id)
        } finally {
          starting.delete(id)
        }
      })
    }
  }

  // --- polling -----------------------------------------------------------------------------------

  function trackNew(e: ChangeEntry, p: ResolvedProject): void {
    state.put({
      origin: p.origin,
      itemId: e.id,
      projectId: p.projectId,
      phase: 'triage',
      branch: null,
      worktreePath: null,
      sessionId: newSessionId(),
      slot: null,
      previewUrl: null,
      reviewedSha: null,
      handledCommentAt: 0,
      costUsd: 0,
      lastError: null,
      attentionReason: null,
      createdAt: now(),
      updatedAt: now(),
      settings: settingsOf(p),
    })
    state.save()
    logger.info(`tracking ${e.id} (${e.status}) in project ${p.projectId} on ${p.origin}`)
  }

  async function pollProject(p: ResolvedProject): Promise<void> {
    const pk = projectKey(p.origin, p.projectId)
    let ps = state.state.projects[pk]
    if (!ps) {
      ps = { watermark: null, startedAt: now() }
      state.state.projects[pk] = ps
      state.save()
    }
    // since is exclusive on the server: step back one ms and reprocess equal-time entries (idempotent).
    const since = Math.max(0, (ps.watermark ? ps.watermark.updatedAt : ps.startedAt) - 1)
    const page = await deps.nootedFor(p.origin).listChangesAll(p.projectId, { since })
    noteAgent(p, page.agent)
    let wm = ps.watermark
    for (const e of page.entries) {
      const id = requestKey(p.origin, e.id)
      cache.set(id, e)
      noteDuringTurn(id, e)
      if (!wm || e.updatedAt > wm.updatedAt || (e.updatedAt === wm.updatedAt && e.id > wm.id)) wm = { updatedAt: e.updatedAt, id: e.id }
      if (state.get(id)) continue
      if ((e.status === 'new' || e.status === 'in_progress') && e.updatedAt >= ps.startedAt) trackNew(e, p)
    }
    if (wm !== ps.watermark) {
      ps.watermark = wm
      state.save()
    }
  }

  /** Cache entries for tracked requests we have not seen since start (recovery). Scans each project from the start. */
  async function fillCache(): Promise<void> {
    const groups = new Map<string, { origin: string; projectId: string; keys: Map<string, string> }>()
    for (const r of state.list()) {
      const id = keyOf(r)
      if ((r.phase === 'done' && !r.unreportedMerge) || cache.has(id) || unfound.has(id) || !usable(r.origin)) continue
      const gk = projectKey(r.origin, r.projectId)
      if (!groups.has(gk)) groups.set(gk, { origin: r.origin, projectId: r.projectId, keys: new Map() })
      groups.get(gk)!.keys.set(r.itemId, id)
    }
    for (const g of groups.values()) {
      try {
        const page = await deps.nootedFor(g.origin).listChangesAll(g.projectId, { since: 0, shouldStop: (es) => [...g.keys.keys()].every((i) => es.some((e) => e.id === i)) })
        noteAgent(g, page.agent)
        for (const e of page.entries) {
          const id = g.keys.get(e.id)
          if (id) cache.set(id, e)
        }
        for (const [itemId, id] of g.keys)
          if (!cache.has(id)) {
            unfound.add(id)
            logger.warn(`${itemId} was not found in project ${g.projectId} on ${g.origin}`)
          }
      } catch (e) {
        if (e instanceof NeedsLoginError) continue // origin marked; its requests wait
        logger.error(`could not refresh project ${g.projectId} on ${g.origin}: ${errMsg(e)}`)
      }
    }
  }

  // --- recovery ----------------------------------------------------------------------------------

  /**
   * Merges a killed runner left unpushed in its own clones. Returns the requests whose release will finish the job;
   * any other merge (approval withdrawn, request gone) is set aside, since it would block the whole repo.
   */
  async function settleInterruptedMerges(): Promise<Set<string>> {
    const resuming = new Set<string>()
    const clones = deps.clones
    if (!clones) return resuming
    for (const { path } of clones.entries()) {
      try {
        await lock.run(path, async () => {
          for (const m of await clones.interruptedMerges(path)) {
            const owner = state.list().find((r) => r.itemId === m.id && r.settings?.repo === path && (r.phase === 'releasing' || r.phase === 'push_pending'))
            if (owner) {
              const id = keyOf(owner)
              const e = cache.get(id)
              // Unknown (its Nooted cannot be reached now) is not the same as withdrawn.
              if (owner.phase === 'push_pending' || e?.approved || (!e && !unfound.has(id))) {
                if (m.merged) resuming.add(id)
                continue
              }
            }
            if (m.merged) {
              const { ref } = await clones.recoverRejected({ path, id: m.id })
              logger.warn(`${m.id}: its merge was never pushed and it is no longer approved; kept as ${ref} in ${path}`)
            }
            await clones.endMerge({ path, id: m.id })
          }
        })
      } catch (e) {
        logger.error(`checking ${path} for an interrupted release failed: ${errMsg(e)}`)
      }
    }
    return resuming
  }

  async function recover(): Promise<void> {
    // Requests migrated from state version 1 carry no settings snapshot yet: take it from the resolved project.
    for (const r of state.list()) {
      if (r.settings || r.phase === 'done') continue
      const p = deps.projects.projectFor(r.origin, r.projectId)
      if (p) patch(keyOf(r), { settings: settingsOf(p) })
    }
    await fillCache()
    const merged = await settleInterruptedMerges()
    for (const r of state.list()) {
      if (r.phase === 'done' && r.slot !== null) deps.slots.reserve(r.slot) // held until it is torn down
      if (r.phase === 'done' || !r.worktreePath) continue
      const id = keyOf(r)
      if (untrusted(r.origin)) {
        if (r.slot !== null) deps.slots.reserve(r.slot) // still its own when it comes back
        continue
      }
      if (!pathExists(r.worktreePath)) {
        // The merge removed it; what is left is the push.
        if (r.phase === 'push_pending' || (r.phase === 'releasing' && merged.has(id))) {
          if (r.slot !== null) deps.slots.reserve(r.slot)
          continue
        }
        if (r.slot !== null) deps.slots.release(r.slot)
        patch(id, { branch: null, worktreePath: null, slot: null, previewUrl: null, sessionStarted: false, needsInstall: false, conflictPaths: null, preMergeTip: null })
        spawnJob(id, () =>
          attend(
            id,
            `The worktree of this request is missing (${r.worktreePath}), so it cannot continue where it left off.`,
            'Comment here and I will start over with a fresh worktree from the default branch.',
            'triage',
            true,
            'worktree_missing',
          ),
        )
        continue
      }
      if (r.slot !== null) deps.slots.reserve(r.slot)
      ensureSession(id)
      const e = cache.get(id)
      // A release killed after its squash: put the branch back, unless that release is about to be finished.
      if (r.preMergeTip && r.phase !== 'push_pending' && !(r.phase === 'releasing' && e?.approved)) {
        try {
          await restoreSquashed(id)
        } catch (err) {
          logger.warn(`${id}: could not put the branch back: ${errMsg(err)}`)
        }
      }
      // Processes died with the previous runner; they are never adopted. Only a request in review that is
      // not approved gets its preview back (implementing restarts it in its own job; approved goes to release).
      if (r.phase === 'review' && e && !e.approved && !ended(e.status)) {
        spawnJob(id, async () => {
          await startPreview(id, { fresh: false })
        })
      }
    }
  }

  // --- origins -----------------------------------------------------------------------------------

  /** Every trusted origin in play: those of the resolved projects and of tracked, unfinished requests. */
  function originsInPlay(): string[] {
    const all = new Set(activeOrigins)
    for (const r of state.list()) if (r.phase !== 'done' && !untrusted(r.origin)) all.add(r.origin)
    return [...all]
  }

  /** A cheap call for each origin that needs login: success (after a `login`) clears it, via the client registry's guard. */
  async function probeOrigins(): Promise<void> {
    for (const origin of originsInPlay()) {
      if (usable(origin)) {
        skippedOrigins.delete(origin)
        continue
      }
      try {
        await deps.nootedFor(origin).listProjects()
      } catch (e) {
        if (!(e instanceof NeedsLoginError)) logger.warn(`probing ${origin} failed: ${errMsg(e)}`)
      }
      if (!usable(origin) && !skippedOrigins.has(origin)) {
        skippedOrigins.add(origin)
        logger.warn(`skipping ${origin} (not signed in): run \`nooted-runner login ${origin}\`; its tracked requests are left untouched`)
      }
    }
  }

  /** Says once per origin which requests are set aside because the config no longer lists it. */
  function noteUntrusted(): void {
    const counts = new Map<string, number>()
    for (const r of state.list()) if (r.phase !== 'done' && untrusted(r.origin)) counts.set(r.origin, (counts.get(r.origin) ?? 0) + 1)
    for (const [origin, n] of counts) {
      if (skippedOrigins.has(origin)) continue
      skippedOrigins.add(origin)
      logger.warn(`setting aside ${n} request${n === 1 ? '' : 's'} on ${origin}, which is not in \`origins\`; add it to the runner config and restart to continue`)
    }
  }

  /** In-flight requests whose repo settings stopped resolving keep running on their snapshot; say so once. */
  function noteUnresolved(resolved: { projects: ResolvedProject[]; skipped: { repo: string; reason: string }[] }): void {
    const ok = new Set(resolved.projects.map((p) => projectKey(p.origin, p.projectId)))
    for (const r of state.list()) {
      if (r.phase === 'done' || !r.worktreePath || !r.settings) continue
      if (ok.has(projectKey(r.origin, r.projectId))) continue
      const skip = resolved.skipped.find((x) => x.repo === r.settings!.repo)
      if (skip) warnSettings(keyOf(r), skip.reason)
    }
  }

  // --- public API --------------------------------------------------------------------------------

  async function tick(): Promise<void> {
    if (stopping) return
    // Not awaited: a slow remote must not delay polling. What it brings is read on a later tick.
    deps.clones?.refreshDue()
    let resolved: Awaited<ReturnType<typeof deps.projects.resolveAll>>
    try {
      resolved = await deps.projects.resolveAll()
    } catch (e) {
      logger.error(`resolving projects failed: ${errMsg(e)}`)
      resolved = { projects: [], skipped: [] }
    }
    activeOrigins = [...new Set(resolved.projects.map((p) => p.origin))]
    noteUnresolved(resolved)
    noteUntrusted()
    await probeOrigins()
    if (!recovered) {
      recovered = true
      await recover()
    }
    for (const p of resolved.projects) {
      if (!usable(p.origin)) continue
      try {
        await pollProject(p)
      } catch (e) {
        if (e instanceof NeedsLoginError) continue // the origin is marked; the others go on
        logger.error(`polling project ${p.projectId} on ${p.origin} failed: ${errMsg(e)}`)
      }
    }
    if (state.list().some((r) => r.phase !== 'done' && !cache.has(keyOf(r)) && !unfound.has(keyOf(r)) && usable(r.origin))) await fillCache()
    await usageTick(resolved.projects)
    // Not awaited: a slow app or remote must not delay polling.
    if (deps.deployments) void track(deps.deployments.tick(resolved.projects.filter((p) => usable(p.origin))))
    for (const r of state.list()) {
      const id = keyOf(r)
      if (running.has(id) || !usable(r.origin)) continue
      const a = decide(id)
      if (a) spawnJob(id, a)
    }
    startQueue()
    for (const r of state.list()) {
      const id = keyOf(r)
      if (!running.has(id) && !starting.has(id) && usable(r.origin)) rest(id)
    }
  }

  function heartbeat(): void {
    if (!deps.heartbeatFile) return
    try {
      mkdirSync(dirname(deps.heartbeatFile), { recursive: true })
      writeFileSync(deps.heartbeatFile, `${now()}\n`, { mode: 0o600 })
    } catch (e) {
      logger.warn(`writing the heartbeat failed: ${errMsg(e)}`)
    }
  }

  async function idle(): Promise<void> {
    while (running.size || background.size || activity.inflight().length) {
      await Promise.allSettled([...running.values(), ...background, ...activity.inflight()])
    }
  }

  return {
    tick,
    idle,
    async run(signal) {
      const aborted = new Promise<void>((r) => {
        if (signal.aborted) r()
        else signal.addEventListener('abort', () => r(), { once: true })
      })
      while (!signal.aborted) {
        try {
          await tick()
          heartbeat()
        } catch (e) {
          logger.error(`tick failed: ${errMsg(e)}`)
        }
        // The runner only gives up when there is no origin left to work with.
        const inPlay = originsInPlay()
        if (!stopping && inPlay.length > 0 && inPlay.every((o) => !usable(o))) {
          const err = new NoUsableOriginError(inPlay)
          logger.error(err.message)
          throw err
        }
        await Promise.race([sleep(config.pollIntervalMs), aborted])
      }
    },
    async shutdown() {
      stopping = true
      for (const id of [...lives.keys()]) {
        await stopProcesses(id)
        lives.get(id)?.session?.unregister()
      }
      lives.clear()
      deps.deployments?.stop()
      await activity.clearAll()
      await Promise.allSettled([...background])
      state.save()
    },
    async adopt(itemId, projectId, origin) {
      const { projects } = await deps.projects.resolveAll()
      const matches = projects.filter((p) => p.projectId === projectId && (!origin || sameOrigin(p.origin, origin)))
      if (matches.length === 0) throw new Error(`Unknown project ${projectId}${origin ? ` on ${origin}` : ''}`)
      if (matches.length > 1) {
        throw new Error(`Project ${projectId} exists on several origins (${matches.map((m) => m.origin).join(', ')}); say which origin`)
      }
      const p = matches[0]!
      if (state.get(requestKey(p.origin, itemId))) return
      const s = await deps.nootedFor(p.origin).getStatus(itemId, { projectId })
      if (ended(s.status)) throw new Error(`Request ${itemId} is ${s.status}; nothing to adopt`)
      const entry: ChangeEntry = {
        id: s.id,
        status: s.status,
        updatedAt: s.updatedAt,
        approved: s.approved,
        latestCommentAuthorKind: null,
        latestCommentAt: null,
        previewUrl: s.previewUrl,
      }
      cache.set(requestKey(p.origin, itemId), entry)
      const pk = projectKey(p.origin, projectId)
      if (!state.state.projects[pk]) state.state.projects[pk] = { watermark: null, startedAt: now() }
      trackNew(entry, p)
    },
    status: () => state.list().map((r) => ({ ...r })),
  }
}
