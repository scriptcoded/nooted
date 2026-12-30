import type { AgentProvider } from '@nooted/shared/agent-settings'
import type { GoUsage, Hold, Usage, UsageSettings } from '@nooted/shared/usage'
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export type RequestPhase =
  | 'triage'
  | 'discussion'
  | 'implementing'
  | 'review'
  | 'releasing'
  | 'push_pending'
  | 'needs_attention'
  | 'done'

/**
 * Settings of one request, resolved when it started (see projects.ts) and refreshed at each new phase.
 * A request keeps driving with these even if its repo's settings file later becomes invalid or untrusted.
 */
export type RequestSettings = {
  /** Absolute path of the main checkout. */
  repo: string
  model?: string
  /** Effective limit (already clamped to the ceiling). */
  costLimitUsd: number
  /** EXTRA protected paths only; release adds them to the built-ins. */
  protectedPaths: string[]
  remote: string
}

/** One Nooted change request the runner is working on. Times are epoch ms. */
export type TrackedRequest = {
  /** Canonical Nooted origin the item lives on. Item ids are only unique per origin. */
  origin: string
  itemId: string
  projectId: string
  phase: RequestPhase
  branch: string | null
  worktreePath: string | null
  /** Claude session uuid, created when tracking starts. */
  sessionId: string
  slot: number | null
  previewUrl: string | null
  /** This request's host name under the preview domain, kept for as long as it is tracked. */
  previewHost?: string | null
  reviewedSha: string | null
  /** Latest human comment time already handed to the agent. */
  handledCommentAt: number
  costUsd: number
  lastError: string | null
  attentionReason: string | null
  createdAt: number
  updatedAt: number
  /** The default branch was merged in and `install` and `setup` have not both succeeded since. */
  needsInstall?: boolean
  /** Files of the merge of the default branch that is open in the worktree, waiting to be resolved. */
  conflictPaths?: string[] | null
  /** The branch's tip before a release squashed it; set until the change is pushed or the branch is put back. */
  preMergeTip?: string | null
  /**
   * The next agent step waits for a usage limit: not checked again before `checkAt`. `pass`: an admin let it run
   * anyway. Cleared as the agent turn starts.
   */
  hold?: (Hold & { checkAt: number; pass?: boolean }) | null
  /** The merge commit of a release that Nooted has not taken yet; set until it has, or the request is dismissed or gone. */
  unreportedMerge?: string | null
  /** A dry-run release was recorded; do not repeat it. */
  simulatedRelease?: boolean
  /** True once the Claude session exists (first turn ran): later turns pass --resume instead of --session-id. */
  sessionStarted?: boolean
  /** Whose session `sessionId` is; absent: Claude's. It can only be resumed there. */
  sessionProvider?: AgentProvider
  /** The session took over from one of the other provider, so it is told that there is earlier work. */
  sessionReplaced?: boolean
  /** Phase to go back to when a needs_attention request is resumed. */
  resumePhase?: RequestPhase | null
  /** Nooted status seen when the request went to needs_attention; a different status resumes it. */
  attentionStatus?: string | null
  /** Resolved settings snapshot; absent only on requests migrated from state version 1 until the runner resolves them. */
  settings?: RequestSettings
}

/** Key of a request in `RunnerState.requests` and of every StateStore helper: `<origin>|<itemId>`. */
export const requestKey = (origin: string, itemId: string): string => `${origin}|${itemId}`
/** Key of a project's polling position in `RunnerState.projects`: `<origin>|<projectId>`. */
export const projectKey = (origin: string, projectId: string): string => `${origin}|${projectId}`

export type ProjectState = {
  /** Cursor from list_changes; null before the first poll. */
  watermark: { updatedAt: number; id: string } | null
  startedAt: number
}

/** Sign-in state of one origin as last seen by a running runner (`since` is epoch ms). */
export type OriginSignIn = { needsLogin: boolean; detail?: string; since: number }

export type RunnerState = {
  version: 2
  /** Keyed by projectKey(origin, projectId). */
  projects: Record<string, ProjectState>
  /** Keyed by requestKey(origin, itemId). */
  requests: Record<string, TrackedRequest>
  /**
   * Per-origin sign-in state, written by the running runner so `status` can say which origin needs `login`.
   * Additive: absent = nothing known.
   */
  origins?: Record<string, OriginSignIn>
  /** The newest figures of the plan's usage, from a reading or from an agent turn. Additive. */
  usage?: Usage
  /** The newest figures of OpenCode Go's usage. Additive. */
  goUsage?: GoUsage
  /** The limits the server last gave, keyed by projectKey(origin, projectId). Additive. */
  usageSettings?: Record<string, UsageSettings>
}

export const STATE_VERSION = 2

export type StateStoreOptions = {
  /**
   * The Nooted origin (normalized) every request in a version 1 state file belongs to: the old config's `url`.
   * Without it a version 1 file is refused rather than guessed at.
   */
  legacyOrigin?: string
}

export type StateStore = {
  /** Reads the file (missing file = empty state) and replaces the in-memory state. Throws on corrupt/newer files. */
  load(): RunnerState
  /** The in-memory state (call load() first). Mutate via the helpers, then save(). */
  readonly state: RunnerState
  /** All helpers take the composite key, see requestKey(origin, itemId). */
  get(key: string): TrackedRequest | undefined
  /** Shallow-merges a patch into an existing request and bumps updatedAt; origin and itemId cannot change. */
  update(key: string, patch: Partial<TrackedRequest>): TrackedRequest
  /** Inserts a full record under requestKey(request.origin, request.itemId). */
  put(request: TrackedRequest): void
  remove(key: string): void
  /** Records (or, with null, forgets) an origin's sign-in state. Call save() afterwards. */
  setOriginSignIn(origin: string, info: OriginSignIn | null): void
  list(): TrackedRequest[]
  /** Atomically persists: temp file in the same dir, then rename. Mode 0600. */
  save(): void
}

export function emptyState(): RunnerState {
  return { version: STATE_VERSION, projects: {}, requests: {} }
}

type V1State = {
  version: 1
  projects: Record<string, ProjectState>
  requests: Record<string, Omit<TrackedRequest, 'origin'>>
}

/** Version 1 -> 2: stamps every request and polling position with the legacy origin. Pure. */
export function migrateV1(v1: V1State, origin: string): RunnerState {
  const projects: Record<string, ProjectState> = {}
  for (const [id, p] of Object.entries(v1.projects)) projects[projectKey(origin, id)] = p
  const requests: Record<string, TrackedRequest> = {}
  for (const r of Object.values(v1.requests)) requests[requestKey(origin, r.itemId)] = { ...r, origin }
  return { version: 2, projects, requests }
}

export function createStateStore(file: string, now: () => number = Date.now, opts: StateStoreOptions = {}): StateStore {
  let state = emptyState()
  const store: StateStore = {
    load() {
      if (!existsSync(file)) {
        state = emptyState()
        return state
      }
      let json: unknown
      try {
        json = JSON.parse(readFileSync(file, 'utf8'))
      } catch (err) {
        throw new Error(`State file ${file} is corrupt (${(err as Error).message}); fix or remove it`)
      }
      const s = json as { version?: unknown; projects?: Record<string, ProjectState>; requests?: Record<string, TrackedRequest> } | null
      if (!s || typeof s !== 'object' || typeof s.version !== 'number') {
        throw new Error(`State file ${file} is corrupt (missing version); fix or remove it`)
      }
      if (s.version > STATE_VERSION) {
        throw new Error(`State file ${file} has version ${s.version}, newer than this runner supports (${STATE_VERSION}); upgrade nooted-runner`)
      }
      if (s.version === 1 && s.projects && s.requests && typeof s.projects === 'object' && typeof s.requests === 'object') {
        if (!opts.legacyOrigin) {
          throw new Error(
            `State file ${file} is from an older runner (version 1) and cannot be migrated: its requests belong to the Nooted origin of the old config's \`url\`, ` +
              'but the config no longer has exactly one such origin. Put the old `url` back in the config (or list that single origin in `origins`), run `nooted-runner status` once to migrate, ' +
              'then change the config; or, if nothing is in progress, remove the state file.',
          )
        }
        // Keep a copy of the old file first; never overwrite an earlier backup.
        try {
          copyFileSync(file, `${file}.v1.bak`, constants.COPYFILE_EXCL)
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
        }
        state = migrateV1(s as unknown as V1State, opts.legacyOrigin)
        store.save()
        return state
      }
      if (s.version !== STATE_VERSION || typeof s.projects !== 'object' || typeof s.requests !== 'object' || !s.projects || !s.requests) {
        throw new Error(`State file ${file} is corrupt (unexpected shape); fix or remove it`)
      }
      state = s as unknown as RunnerState
      return state
    },
    get state() {
      return state
    },
    get: (key) => state.requests[key],
    update(key, patch) {
      const current = state.requests[key]
      if (!current) throw new Error(`Unknown tracked request ${key}`)
      const next = { ...current, ...patch, origin: current.origin, itemId: current.itemId, updatedAt: now() }
      state.requests[key] = next
      return next
    },
    put(request) {
      state.requests[requestKey(request.origin, request.itemId)] = request
    },
    remove(key) {
      delete state.requests[key]
    },
    setOriginSignIn(origin, info) {
      if (info) (state.origins ??= {})[origin] = info
      else if (state.origins) delete state.origins[origin]
    },
    list: () => Object.values(state.requests),
    save() {
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 })
      chmodSync(tmp, 0o600)
      renameSync(tmp, file)
    },
  }
  return store
}
