import type { ReplyFields } from '@nooted/shared/agent-reply'
import { DEFAULT_AGENT_MODELS, DEFAULT_GO_MODELS, isAgentModel, isAgentProvider, isGoModel, type AgentSettings } from '@nooted/shared/agent-settings'
import type { ReleaseModel } from '@nooted/shared/request-status'
import type { GoKeyState, GoUsage, Hold, Usage, UsageSettings } from '@nooted/shared/usage'
import { auth, UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { NeedsLoginError } from './auth.ts'
import type { FileAuthProvider } from './auth.ts'

/** Statuses the runner may set (never `approved`; the server refuses it too). */
/** Whether the tunnel behind a preview URL answers. */
export type PreviewStatus = 'connecting' | 'ready' | 'unreachable'
export type SettableStatus = 'new' | 'in_progress' | 'done' | 'dismissed'

/** States the runner reports with set_agent_activity (the server enforces the same vocabulary). */
export type AgentActivityState =
  | 'queued'
  | 'thinking'
  | 'implementing'
  | 'starting_preview'
  | 'testing'
  | 'releasing'
  | 'waiting'
  | 'needs_attention'
  | 'held'

/** What the server keeps about a project's usage limits, as sync_usage answers. */
export type UsageSync = {
  settings: UsageSettings
  /** Items whose held step an admin let run anyway. */
  runAnyway: string[]
}

/** What the runner says about OpenCode Go: whether its key works, and Go's usage (null while unknown). */
export type GoReport = { key: GoKeyState; usage: GoUsage | null }

/** A merged request still waiting to go live, as list_deployments gives it. */
export type DeploymentEntry = {
  itemId: string
  mergeCommit: string
  /** null until a release model has been reported. */
  release: ReleaseModel | null
  devLive: boolean
  productionLive: boolean
}

/** A value left out stays as Nooted has it. */
export type DeploymentReport = { release: ReleaseModel; devLive?: boolean; productionLive?: boolean }

/** A tool call came back with isError. The message is the server's text. */
export class NootedToolError extends Error {
  readonly tool: string
  constructor(tool: string, message: string) {
    super(message)
    this.name = 'NootedToolError'
    this.tool = tool
  }
}

export type ProjectInfo = { id: string; name: string }

export type ChangeEntry = {
  id: string
  status: string
  updatedAt: number
  approved: boolean
  latestCommentAuthorKind: 'user' | 'agent' | null
  latestCommentAt: number | null
  previewUrl: string | null
}

export type ChangesPage = {
  entries: ChangeEntry[]
  /** Pass as `after` to continue; null when there is nothing more. */
  nextCursor: string | null
  /** Whether agent work is paused and which models to use; left out by a server that doesn't say. */
  agent?: AgentSettings
}

/** MCP content block as returned by the server (text and image), passed through untouched. */
export type ContentBlock = CallToolResult['content'][number]

export type RequestRead = {
  content: ContentBlock[]
  /** The first text block: the Markdown digest. */
  digest: string
}

export type ItemStatus = { id: string; status: string; approved: boolean; updatedAt: number; previewUrl: string | null }

export type NootedClient = {
  listProjects(): Promise<ProjectInfo[]>
  /** One page of list_changes (oldest activity first). */
  listChanges(projectId: string, opts: { since: number; after?: string; limit?: number }): Promise<ChangesPage>
  /**
   * Pages through list_changes from `since` until exhausted or `shouldStop(entriesSoFar)` returns true.
   * nextCursor is null when exhausted, else the cursor to resume from (pass as `after` with the same `since`).
   */
  listChangesAll(
    projectId: string,
    opts: { since: number; after?: string; limit?: number; shouldStop?: (entries: ChangeEntry[]) => boolean },
  ): Promise<ChangesPage>
  getRequest(itemId: string): Promise<RequestRead>
  addComment(itemId: string, body: string, attachmentIds?: string[], fields?: ReplyFields): Promise<{ commentId: string }>
  uploadAttachment(itemId: string, bytes: Uint8Array): Promise<string>
  /** Empty string clears the preview URL. `status` says whether the tunnel behind it answers (omitted: none). */
  setPreviewUrl(itemId: string, url: string, status?: PreviewStatus): Promise<void>
  setStatus(itemId: string, status: SettableStatus): Promise<void>
  /** Report (or, with 'clear', remove) the agent's activity. Re-sending the same state is a heartbeat. `hold` goes with 'held'. */
  setAgentActivity(itemId: string, state: AgentActivityState | 'clear', detail?: string, hold?: Hold): Promise<void>
  /** Stores the plan's usage (left out: nothing to store) and fetches the project's limits. Needs an instance admin. */
  syncUsage(projectId: string, usage?: Usage | 'unknown', go?: GoReport): Promise<UsageSync>
  /** Stores the commit a released request became on the default branch. */
  recordMerge(itemId: string, commit: string): Promise<void>
  setDeployment(itemId: string, report: DeploymentReport): Promise<void>
  listDeployments(projectId: string): Promise<DeploymentEntry[]>
  /**
   * Fresh, authoritative status + approved flag of one item, read from list_changes' structured output
   * (the same source the poll uses). Needs the item's project; `sinceUpdatedAt` (the activity time last seen, default 0)
   * bounds the scan: the item's activity time can only have moved forward, so it is always in the result.
   */
  getStatus(itemId: string, opts: { projectId: string; sinceUpdatedAt?: number }): Promise<ItemStatus>
  close(): Promise<void>
}

export type NootedClientOptions = {
  /** The MCP endpoint, or the Nooted origin (then `/mcp` is appended). */
  url: string
  provider: FileAuthProvider
  fetchFn?: FetchLike
  now?: () => number
  /** Refresh the access token when it expires within this window. Default 60 s. */
  refreshWindowMs?: number
}

export function mcpEndpoint(url: string): URL {
  const u = new URL(url)
  if (!u.pathname.replace(/\/+$/, '').endsWith('/mcp')) u.pathname = `${u.pathname.replace(/\/+$/, '')}/mcp`
  return u
}

const MAX_PAGE = 50

function textOf(result: CallToolResult): string {
  return result.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function parseEntry(raw: unknown): ChangeEntry {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.status !== 'string' || typeof raw.updatedAt !== 'number') {
    throw new Error('Unexpected list_changes entry shape')
  }
  const lc = isRecord(raw.latestComment) ? raw.latestComment : null
  const kind = lc?.authorKind
  return {
    id: raw.id,
    status: raw.status,
    updatedAt: raw.updatedAt,
    approved: raw.approved === true,
    latestCommentAuthorKind: kind === 'user' || kind === 'agent' ? kind : null,
    latestCommentAt: lc && typeof lc.createdAt === 'number' ? lc.createdAt : null,
    previewUrl: typeof raw.previewUrl === 'string' ? raw.previewUrl : null,
  }
}

function parseAgent(raw: unknown): AgentSettings | undefined {
  if (raw === undefined) return undefined
  if (!isRecord(raw) || typeof raw.paused !== 'boolean') throw new Error('Unexpected list_changes agent shape')
  // Only ever a model the runner knows: one it doesn't is taken as the default.
  return {
    paused: raw.paused,
    triageModel: isAgentModel(raw.triageModel) ? raw.triageModel : DEFAULT_AGENT_MODELS.triageModel,
    workModel: isAgentModel(raw.workModel) ? raw.workModel : DEFAULT_AGENT_MODELS.workModel,
    ...goOf(raw),
  }
}

/** Nothing from a server that names no provider: everything runs on Claude then. */
function goOf(raw: Record<string, unknown>): Partial<AgentSettings> {
  if (raw.provider === undefined) return {}
  return {
    // A provider the runner doesn't know is taken as Claude, like a server that names none.
    provider: isAgentProvider(raw.provider) ? raw.provider : 'claude',
    goTriageModel: isGoModel(raw.goTriageModel) ? raw.goTriageModel : DEFAULT_GO_MODELS.goTriageModel,
    goWorkModel: isGoModel(raw.goWorkModel) ? raw.goWorkModel : DEFAULT_GO_MODELS.goWorkModel,
    claudeItems: Array.isArray(raw.claudeItems) ? raw.claudeItems.filter((id): id is string => typeof id === 'string') : [],
  }
}

function parseDeployment(raw: unknown): DeploymentEntry {
  if (!isRecord(raw) || typeof raw.itemId !== 'string' || typeof raw.mergeCommit !== 'string') throw new Error('Unexpected list_deployments entry shape')
  const release = raw.release === 'github_release' || raw.release === 'push_to_main' ? raw.release : null
  return { itemId: raw.itemId, mergeCommit: raw.mergeCommit, release, devLive: raw.devLive === true, productionLive: raw.productionLive === true }
}

export function createNootedClient(opts: NootedClientOptions): NootedClient {
  const endpoint = mcpEndpoint(opts.url)
  const now = opts.now ?? Date.now
  const window = opts.refreshWindowMs ?? 60_000
  let client: Client | null = null
  // Calls are serialized: Nooted rotates refresh tokens, so two concurrent refreshes would invalidate each other.
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  const toLoginError = (err: unknown): unknown => {
    if (err instanceof NeedsLoginError) return err
    if (err instanceof UnauthorizedError) return new NeedsLoginError()
    if (err instanceof StreamableHTTPError && err.code === 401) return new NeedsLoginError()
    return err
  }

  async function drop() {
    const c = client
    client = null
    await c?.close().catch(() => {})
  }

  async function connect(): Promise<Client> {
    if (client) return client
    if (!opts.provider.hasTokens()) throw new NeedsLoginError('no stored credentials')
    const exp = opts.provider.accessTokenExpiresAt()
    if (exp !== null && exp - now() < window) {
      // Refresh ahead of expiry. Throws NeedsLoginError (headless provider) when the refresh token is rejected.
      const r = await auth(opts.provider, {
        serverUrl: endpoint,
        ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
      })
      if (r !== 'AUTHORIZED') throw new NeedsLoginError()
    }
    const c = new Client({ name: 'nooted-runner', version: '0.1.0' })
    const transport = new StreamableHTTPClientTransport(endpoint, {
      authProvider: opts.provider,
      ...(opts.fetchFn ? { fetch: opts.fetchFn } : {}),
    })
    await c.connect(transport)
    client = c
    return c
  }

  function call(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    return serial(async () => {
      let result: CallToolResult
      try {
        const c = await connect()
        result = (await c.callTool({ name, arguments: args })) as CallToolResult
      } catch (err) {
        await drop()
        throw toLoginError(err)
      }
      if (result.isError) throw new NootedToolError(name, textOf(result) || `${name} failed`)
      return result
    })
  }

  const structured = (name: string, r: CallToolResult): Record<string, unknown> => {
    if (!isRecord(r.structuredContent)) throw new Error(`${name} returned no structured content`)
    return r.structuredContent
  }

  async function listChanges(projectId: string, o: { since: number; after?: string; limit?: number }): Promise<ChangesPage> {
    const r = await call('list_changes', {
      projectId,
      since: o.since,
      ...(o.after ? { cursor: o.after } : {}),
      ...(o.limit ? { limit: Math.min(o.limit, MAX_PAGE) } : {}),
    })
    const s = structured('list_changes', r)
    if (!Array.isArray(s.entries)) throw new Error('Unexpected list_changes output')
    const agent = parseAgent(s.agent)
    return { entries: s.entries.map(parseEntry), nextCursor: typeof s.nextCursor === 'string' ? s.nextCursor : null, ...(agent ? { agent } : {}) }
  }

  async function listChangesAll(
    projectId: string,
    o: { since: number; after?: string; limit?: number; shouldStop?: (entries: ChangeEntry[]) => boolean },
  ): Promise<ChangesPage> {
    const entries: ChangeEntry[] = []
    let after = o.after
    for (;;) {
      const page = await listChanges(projectId, { since: o.since, ...(after ? { after } : {}), ...(o.limit ? { limit: o.limit } : {}) })
      entries.push(...page.entries)
      // The last page's is the newest.
      const agent = page.agent ? { agent: page.agent } : {}
      if (page.nextCursor === null) return { entries, nextCursor: null, ...agent }
      after = page.nextCursor
      if (o.shouldStop?.(entries)) return { entries, nextCursor: after, ...agent }
    }
  }

  return {
    async listProjects() {
      const r = await call('list_projects', {})
      // No structured output: lines of "- <name> (id <id>)".
      const out: ProjectInfo[] = []
      for (const line of textOf(r).split('\n')) {
        const m = /^- (.*) \(id ([^)\s]+)\)$/.exec(line)
        if (m) out.push({ name: m[1]!, id: m[2]! })
      }
      return out
    },
    listChanges,
    listChangesAll,
    async getRequest(itemId) {
      const r = await call('get_feedback', { itemId })
      const first = r.content.find((b) => b.type === 'text')
      return { content: r.content, digest: first && first.type === 'text' ? first.text : '' }
    },
    async addComment(itemId, body, attachmentIds, fields) {
      // A field left out stays out: an older server doesn't know any of them.
      const set = Object.fromEntries(Object.entries(fields ?? {}).filter(([, v]) => v !== undefined))
      const r = await call('add_comment', { itemId, body, ...(attachmentIds?.length ? { attachmentIds } : {}), ...set })
      const id = structured('add_comment', r).commentId
      if (typeof id !== 'string') throw new Error('add_comment returned no comment id')
      return { commentId: id }
    },
    async uploadAttachment(itemId, bytes) {
      const r = await call('upload_attachment', { itemId, data: Buffer.from(bytes).toString('base64') })
      const id = structured('upload_attachment', r).attachmentId
      if (typeof id !== 'string') throw new Error('upload_attachment returned no attachment id')
      return id
    },
    async setPreviewUrl(itemId, url, status) {
      await call('set_preview_url', { itemId, url, ...(status ? { status } : {}) })
    },
    async setStatus(itemId, status) {
      await call('set_feedback_status', { itemId, status })
    },
    async setAgentActivity(itemId, state, detail, hold) {
      await call('set_agent_activity', {
        itemId,
        state,
        ...(detail !== undefined && state !== 'clear' ? { detail } : {}),
        ...(hold && state === 'held' ? { reason: hold.reason, ...(hold.until === null ? {} : { until: hold.until }) } : {}),
      })
    },
    async syncUsage(projectId, usage, go) {
      const s = structured('sync_usage', await call('sync_usage', { projectId, ...(usage !== undefined ? { usage } : {}), ...(go ? { go } : {}) }))
      const settings = isRecord(s.settings) ? s.settings : {}
      const { fiveHourMark, aheadOfPace } = settings
      if (typeof fiveHourMark !== 'number' || typeof aheadOfPace !== 'number' || !Array.isArray(s.runAnyway)) throw new Error('Unexpected sync_usage output')
      return { settings: { fiveHourMark, aheadOfPace }, runAnyway: s.runAnyway.filter((id): id is string => typeof id === 'string') }
    },
    async recordMerge(itemId, commit) {
      await call('record_merge', { itemId, commit })
    },
    async setDeployment(itemId, report) {
      await call('set_deployment', { itemId, ...report })
    },
    async listDeployments(projectId) {
      const items = structured('list_deployments', await call('list_deployments', { projectId })).items
      if (!Array.isArray(items)) throw new Error('Unexpected list_deployments output')
      return items.map(parseDeployment)
    },
    async getStatus(itemId, o) {
      // since is exclusive; step back one so an item whose activity time equals the last seen one is included.
      const since = Math.max(0, (o.sinceUpdatedAt ?? 0) - 1)
      const found: ChangeEntry[] = []
      await listChangesAll(o.projectId, { since, limit: MAX_PAGE, shouldStop: (es) => es.some((e) => e.id === itemId) }).then((p) =>
        found.push(...p.entries),
      )
      const e = found.find((x) => x.id === itemId)
      if (!e) throw new NootedToolError('list_changes', `Change request ${itemId} not found in project ${o.projectId} (activity after ${since})`)
      return { id: e.id, status: e.status, approved: e.approved, updatedAt: e.updatedAt, previewUrl: e.previewUrl }
    },
    close: () => serial(drop),
  }
}
