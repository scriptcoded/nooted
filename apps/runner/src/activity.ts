import type { Hold } from '@nooted/shared/usage'
import { NeedsLoginError } from './auth.ts'
import type { Logger } from './log.ts'
import type { AgentActivityState, NootedClient } from './nooted-client.ts'

/**
 * The only texts the runner ever reports. They are fixed here (or, for needs_attention, derived from the runner's own
 * attention reason by `attentionDetail`); agent text never reaches the reported detail.
 */
export const ACTIVITY_TEXT = {
  queued: 'Waiting for a free slot',
  triage: 'Reading the request',
  discussion: 'Replying to your comment',
  startingPreview: 'Booting the preview',
  implementing: 'Making the change',
  testing: 'Running the tests',
  releasing: 'Merging and pushing',
  releasingDryRun: 'Checking the release (dry run)',
  waitingReply: 'Waiting for your reply',
  waitingReview: 'Waiting for your review and approval',
  held: 'Waiting for a usage limit',
  paused: 'Agent work is paused',
} as const

/** Why a request needs attention. The reported detail is a fixed phrase per cause, never the reason text. */
export type AttentionCause =
  | 'agent_failed'
  | 'agent_timeout'
  | 'cost_limit'
  | 'preview_failed'
  | 'service_check'
  | 'manifest'
  | 'repo_not_ready'
  | 'worktree_missing'
  | 'merge_conflict'
  | 'push_rejected'
  | 'other'

export const ATTENTION_TEXT: Record<AttentionCause, string> = {
  agent_failed: 'The agent turn failed',
  agent_timeout: 'The agent turn timed out',
  cost_limit: 'Cost limit reached',
  preview_failed: 'The preview did not start',
  service_check: 'A required service is not running',
  manifest: 'The preview manifest is missing or invalid',
  repo_not_ready: 'The repository needs updating',
  worktree_missing: 'The worktree is missing',
  merge_conflict: 'The release hit a merge conflict',
  push_rejected: 'The push was rejected',
  other: 'Needs your attention',
}

export const attentionDetail = (cause: AttentionCause | undefined): string => ATTENTION_TEXT[cause ?? 'other']

/** Picks the cause of a release `needs_attention` outcome from the runner's own message wording (only the phrase is chosen from it). */
export function releaseCause(message: string): AttentionCause {
  if (/rejected the push/.test(message)) return 'push_rejected'
  if (/conflicts with/.test(message)) return 'merge_conflict'
  if (/^Cannot release:/.test(message)) return 'repo_not_ready'
  return 'other'
}

export type ActivityReporterDeps = {
  /** The (guarded) client of an origin. */
  nootedFor(origin: string): Pick<NootedClient, 'setAgentActivity'>
  /** False for an origin that needs a login: nothing is sent to it. */
  isUsable(origin: string): boolean
  /** The heartbeat only covers requests that are still tracked. */
  isTracked(key: string): boolean
  logger: Pick<Logger, 'warn'>
  /** Heartbeat interval (default 20 s). */
  intervalMs?: number
  /** Starts a repeating timer and returns its cancel function (default: unref'd setInterval). Tests inject a fake clock. */
  setInterval?: (fn: () => void, ms: number) => () => void
}

export type ActivityReporter = {
  /** Records the request's current activity; sends it right away when the state or detail changed. Never throws. */
  set(key: string, origin: string, itemId: string, state: AgentActivityState, detail: string, hold?: Hold): void
  /** Sends `clear` and forgets the request. */
  clear(key: string): void
  /** Clears every tracked request (clean shutdown), waits for the sends, and stops reporting. */
  clearAll(): Promise<void>
  /** The activity currently recorded for a request. */
  current(key: string): { state: AgentActivityState; detail: string } | undefined
  /** Sends still in flight (for idle()). */
  inflight(): Promise<unknown>[]
}

type Entry = { origin: string; itemId: string; state: AgentActivityState; detail: string; hold?: Hold }

const defaultSetInterval = (fn: () => void, ms: number): (() => void) => {
  const t = setInterval(fn, ms)
  t.unref()
  return () => clearInterval(t)
}

export function createActivityReporter(deps: ActivityReporterDeps): ActivityReporter {
  const intervalMs = deps.intervalMs ?? 20_000
  const startTimer = deps.setInterval ?? defaultSetInterval
  const entries = new Map<string, Entry>()
  const pending = new Map<string, Promise<void>>() // latest send per request, for heartbeat skipping
  const all = new Set<Promise<void>>()
  const failing = new Set<string>()
  let cancel: (() => void) | null = null
  let closed = false

  function send(key: string, origin: string, itemId: string, state: AgentActivityState | 'clear', detail?: string, hold?: Hold): void {
    if (!deps.isUsable(origin)) return
    let p: Promise<void>
    try {
      p = deps.nootedFor(origin).setAgentActivity(itemId, state, detail, ...(hold ? ([hold] as const) : []))
    } catch (e) {
      p = Promise.reject(e)
    }
    const done: Promise<void> = p.then(
      () => void failing.delete(origin),
      (e: unknown) => {
        if (e instanceof NeedsLoginError) return // the origin is marked and logged elsewhere
        if (!failing.has(origin)) {
          failing.add(origin)
          deps.logger.warn(`activity reporting to ${origin} failed: ${e instanceof Error ? e.message : String(e)}`)
        }
      },
    )
    pending.set(key, done)
    all.add(done)
    const fin = () => {
      all.delete(done)
      if (pending.get(key) === done) pending.delete(key)
    }
    void done.then(fin, fin)
  }

  function heartbeat(): void {
    for (const [key, e] of [...entries]) {
      if (!deps.isTracked(key)) {
        entries.delete(key)
        continue
      }
      if (pending.has(key)) continue
      send(key, e.origin, e.itemId, e.state, e.detail, e.hold)
    }
    stopTimerIfIdle()
  }

  function stopTimerIfIdle(): void {
    if (entries.size === 0 && cancel) {
      cancel()
      cancel = null
    }
  }

  return {
    set(key, origin, itemId, state, detail, hold) {
      if (closed) return
      const prev = entries.get(key)
      entries.set(key, { origin, itemId, state, detail, ...(hold ? { hold } : {}) })
      if (!cancel) cancel = startTimer(heartbeat, intervalMs)
      if (prev && prev.state === state && prev.detail === detail && prev.hold?.reason === hold?.reason && prev.hold?.until === hold?.until) return
      send(key, origin, itemId, state, detail, hold)
    },
    clear(key) {
      const e = entries.get(key)
      if (!e) return
      entries.delete(key)
      send(key, e.origin, e.itemId, 'clear')
      stopTimerIfIdle()
    },
    async clearAll() {
      closed = true
      for (const [key, e] of [...entries]) {
        entries.delete(key)
        send(key, e.origin, e.itemId, 'clear')
      }
      stopTimerIfIdle()
      await Promise.allSettled([...all])
    },
    current(key) {
      const e = entries.get(key)
      return e && { state: e.state, detail: e.detail }
    },
    inflight: () => [...all],
  }
}
