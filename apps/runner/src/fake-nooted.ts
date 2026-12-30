// Test helper (not a test): a fake Nooted with OAuth endpoints and the MCP tools the runner uses, over node:http.
import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

export type FakeChange = {
  id: string
  status: string
  updatedAt: number
  approved: boolean
  latestComment: { authorKind: 'user' | 'agent'; createdAt: number } | null
  previewUrl: string | null
}

// Loose: it records what it is sent, the reply fields included.
const COMMENT_INPUT = z.looseObject({ itemId: z.string(), body: z.string(), attachmentIds: z.array(z.string()).optional() })

export type WorldComment = { id: string; authorKind: 'user' | 'agent'; body: string; createdAt: number; attachmentIds: string[]; fields?: Record<string, unknown> }
export type WorldItem = {
  id: string
  projectId: string
  status: string
  updatedAt: number
  previewUrl: string | null
  /** Status last sent with the preview URL ('connecting' | 'ready' | 'unreachable'), null when none. */
  previewStatus?: string | null
  comments: WorldComment[]
  /** The merge record of the three deployment tools; removed when the status leaves done. */
  deployment?: { mergeCommit: string; release: 'github_release' | 'push_to_main' | null; devLive: boolean; productionLive: boolean }
}

/**
 * Optional stateful model (enable with fake.useWorld()): the item tools behave like the real server.
 * approved === (status is 'approved'); an agent comment or a new preview URL withdraws an approval
 * (status approved -> in_progress). Human actions are the humanComment, setStatus and approve helpers.
 */
export type FakeWorld = {
  items: Map<string, WorldItem>
  attachments: { itemId: string; bytes: number }[]
  addItem(id: string, opts?: { projectId?: string; status?: string }): WorldItem
  humanComment(id: string, body: string): void
  setStatus(id: string, status: string): void
  approve(id: string): void
  /** An agent comment as the add_comment tool would record it (withdraws approval). */
  agentComment(id: string, body: string): void
  isApproved(id: string): boolean
}

export type ActivityReport = { state: string; detail: string | null; at: number }
export type ActivityRow = { state: string; detail: string | null; since: number; heartbeatAt: number }

export type FakeNooted = {
  /** Every set_agent_activity call per item, in order ('clear' included as state 'clear'). */
  activity: Map<string, ActivityReport[]>
  /** The current activity row per item (same-state report keeps `since`; clear removes it). */
  activityRows: Map<string, ActivityRow>
  /** When set, set_agent_activity answers with a tool error carrying this text. */
  failActivity: string | null

  /** What list_changes says about the project's agent; null, as an older server, says nothing. */
  agent: { paused: boolean; triageModel: string; workModel: string; provider?: string; goTriageModel?: string; goWorkModel?: string; claudeItems?: string[] } | null

  /** What sync_usage answers, and what it was last sent. */
  usageSync: { settings: { fiveHourMark: number; aheadOfPace: number }; runAnyway: string[] }
  storedUsage: unknown
  storedGo: unknown

  /** The stateful model, once useWorld() was called. */
  world: FakeWorld | null
  useWorld(): FakeWorld
  origin: string
  mcpUrl: string
  registrations: Record<string, unknown>[]
  authorizeQueries: URLSearchParams[]
  tokenRequests: URLSearchParams[]
  calls: Array<{ tool: string; args: Record<string, unknown> }>
  changes: FakeChange[]
  /** Seconds the next issued access tokens live. */
  expiresIn: number
  /** When true the token endpoint rejects refresh_token grants with invalid_grant. */
  failRefresh: boolean
  /** Drop all access tokens server-side (so the next call gets a 401). */
  revokeAccessTokens(): void
  close(): Promise<void>
}

const b64url = (b: Buffer) => b.toString('base64url')
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

export async function startFakeNooted(): Promise<FakeNooted> {
  const accessTokens = new Set<string>()
  const refreshTokens = new Set<string>()
  const codes = new Map<string, { challenge: string; redirectUri: string }>()
  const clients = new Map<string, string[]>()
  let base = ''

  let lastStamp = 0
  const stamp = () => (lastStamp = Math.max(Date.now(), lastStamp + 1))
  const makeWorld = (): FakeWorld => {
    const items = new Map<string, WorldItem>()
    let n = 0
    const get = (id: string) => {
      const it = items.get(id)
      if (!it) throw new Error(`no item ${id}`)
      return it
    }
    const withdraw = (it: WorldItem) => {
      if (it.status === 'approved') it.status = 'in_progress'
    }
    const addComment = (id: string, authorKind: 'user' | 'agent', body: string, attachmentIds: string[] = []) => {
      const it = get(id)
      const c: WorldComment = { id: `c${++n}`, authorKind, body, createdAt: stamp(), attachmentIds }
      it.comments.push(c)
      if (authorKind === 'agent') withdraw(it)
      it.updatedAt = c.createdAt
      return c
    }
    return {
      items,
      attachments: [],
      addItem(id, o = {}) {
        const it: WorldItem = { id, projectId: o.projectId ?? 'p1', status: o.status ?? 'new', updatedAt: stamp(), previewUrl: null, comments: [] }
        items.set(id, it)
        return it
      },
      humanComment: (id, body) => void addComment(id, 'user', body),
      setStatus(id, status) {
        const it = get(id)
        if (it.status === 'done' && status !== 'done') delete it.deployment
        it.status = status
        it.updatedAt = stamp()
      },
      approve(id) {
        this.setStatus(id, 'approved')
      },
      agentComment: (id, body) => void addComment(id, 'agent', body),
      isApproved: (id) => get(id).status === 'approved',
    }
  }
  const fake: FakeNooted = {
    activity: new Map(),
    activityRows: new Map(),
    failActivity: null,
    agent: null,
    usageSync: { settings: { fiveHourMark: 60, aheadOfPace: 15 }, runAnyway: [] },
    storedUsage: undefined,
    storedGo: undefined,
    world: null,
    useWorld: () => (fake.world ??= makeWorld()),
    origin: '',
    mcpUrl: '',
    registrations: [],
    authorizeQueries: [],
    tokenRequests: [],
    calls: [],
    changes: [],
    expiresIn: 3600,
    failRefresh: false,
    revokeAccessTokens: () => accessTokens.clear(),
    close: () => new Promise((res) => (server.closeAllConnections(), server.close(() => res()))),
  }

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) =>
    res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
  const readBody = async (req: IncomingMessage) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    return Buffer.concat(chunks).toString('utf8')
  }

  const agentSays = () => (fake.agent ? { agent: fake.agent } : {})

  function buildMcp() {
    const mcp = new McpServer({ name: 'fake-nooted', version: '0' })
    const rec = (tool: string, args: Record<string, unknown>) => fake.calls.push({ tool, args })
    const text = (t: string, extra: Record<string, unknown> = {}) => ({ content: [{ type: 'text' as const, text: t }], ...extra })
    mcp.registerTool('list_projects', {}, async () => {
      rec('list_projects', {})
      return text('- Site (id p1)\n- Docs (id p2)')
    })
    mcp.registerTool(
      'set_agent_activity',
      {
        inputSchema: {
          itemId: z.string(),
          state: z.enum(['queued', 'thinking', 'implementing', 'starting_preview', 'testing', 'releasing', 'waiting', 'needs_attention', 'held', 'clear']),
          detail: z.string().max(120).optional(),
          reason: z.enum(['five_hour', 'weekly', 'paused']).optional(),
          until: z.number().optional(),
        },
      },
      async (args) => {
        rec('set_agent_activity', args)
        if (fake.failActivity) return text(fake.failActivity, { isError: true })
        const at = Date.now()
        const log = fake.activity.get(args.itemId) ?? []
        log.push({ state: args.state, detail: args.detail ?? null, at })
        fake.activity.set(args.itemId, log)
        if (args.state === 'clear') fake.activityRows.delete(args.itemId)
        else {
          const prev = fake.activityRows.get(args.itemId)
          fake.activityRows.set(args.itemId, {
            state: args.state,
            detail: args.detail ?? null,
            since: prev && prev.state === args.state ? prev.since : at,
            heartbeatAt: at,
          })
        }
        return text('ok')
      },
    )
    mcp.registerTool('sync_usage', { inputSchema: { projectId: z.string(), usage: z.unknown().optional(), go: z.unknown().optional() } }, async (args) => {
      rec('sync_usage', args)
      if (args.go !== undefined) fake.storedGo = args.go
      if (args.usage !== undefined) fake.storedUsage = args.usage
      return text('ok', { structuredContent: fake.usageSync })
    })
    const w = fake.world
    if (w) {
      mcp.registerTool(
        'list_changes',
        { inputSchema: { projectId: z.string(), since: z.number().optional(), cursor: z.string().optional(), limit: z.number().optional() } },
        async (args) => {
          rec('list_changes', args)
          const sorted = [...w.items.values()].filter((i) => i.projectId === args.projectId && i.updatedAt > (args.since ?? 0)).sort((a, b) => a.updatedAt - b.updatedAt)
          const start = args.cursor ? Number(Buffer.from(args.cursor, 'base64url').toString()) : 0
          const limit = args.limit ?? 20
          const entries = sorted.slice(start, start + limit).map((i) => {
            const last = i.comments.at(-1)
            return {
              id: i.id,
              status: i.status,
              updatedAt: i.updatedAt,
              approved: i.status === 'approved',
              latestComment: last ? { authorKind: last.authorKind, createdAt: last.createdAt } : null,
              previewUrl: i.previewUrl,
            }
          })
          const nextCursor = start + limit < sorted.length ? Buffer.from(String(start + limit)).toString('base64url') : null
          return text('changes', { structuredContent: { entries, nextCursor, ...agentSays() } })
        },
      )
      mcp.registerTool('record_merge', { inputSchema: { itemId: z.string(), commit: z.string() } }, async (args) => {
        rec('record_merge', args)
        const it = w.items.get(args.itemId)
        if (!it) return text('Not found.', { isError: true })
        if (it.deployment?.mergeCommit !== args.commit) it.deployment = { mergeCommit: args.commit, release: null, devLive: false, productionLive: false }
        return text('ok', { structuredContent: { itemId: it.id, mergeCommit: args.commit } })
      })
      mcp.registerTool(
        'set_deployment',
        { inputSchema: { itemId: z.string(), release: z.enum(['github_release', 'push_to_main']), devLive: z.boolean().optional(), productionLive: z.boolean().optional() } },
        async (args) => {
          rec('set_deployment', args)
          const it = w.items.get(args.itemId)
          if (!it) return text('Not found.', { isError: true })
          if (!it.deployment) return text('No merge commit has been recorded for this request.', { isError: true })
          if (it.status !== 'done') return text('The request is not Done.', { isError: true })
          const d = it.deployment
          d.release = args.release
          d.devLive = args.devLive ?? d.devLive
          d.productionLive = args.productionLive ?? d.productionLive
          return text('ok', { structuredContent: { firstDevLive: false, firstProductionLive: false } })
        },
      )
      mcp.registerTool('list_deployments', { inputSchema: { projectId: z.string() } }, async (args) => {
        rec('list_deployments', args)
        const items = [...w.items.values()]
          .filter((i) => i.projectId === args.projectId && i.status === 'done' && i.deployment && !i.deployment.productionLive)
          .map((i) => ({ itemId: i.id, ...i.deployment! }))
        return text('deployments', { structuredContent: { items } })
      })
      mcp.registerTool('get_feedback', { inputSchema: { itemId: z.string() } }, async (args) => {
        rec('get_feedback', args)
        const it = w.items.get(args.itemId)
        if (!it) return text('Not found.', { isError: true })
        const thread = it.comments.map((c) => `- [${c.authorKind}] ${c.body}`).join('\n')
        return text(`# Digest of ${it.id} (status ${it.status})\n\n${thread}`)
      })
      mcp.registerTool(
        'add_comment',
        { inputSchema: COMMENT_INPUT },
        async (args) => {
          rec('add_comment', args)
          if (!w.items.has(args.itemId)) return text('Not found.', { isError: true })
          const before = w.items.get(args.itemId)!.comments.length
          w.agentComment(args.itemId, args.body)
          const c = w.items.get(args.itemId)!.comments[before]!
          c.attachmentIds = args.attachmentIds ?? []
          const { itemId: _, body: _body, attachmentIds: _ids, ...fields } = args
          c.fields = fields
          return text(`Comment ${c.id} posted.`, { structuredContent: { commentId: c.id } })
        },
      )
      mcp.registerTool('upload_attachment', { inputSchema: { itemId: z.string(), data: z.string() } }, async (args) => {
        rec('upload_attachment', args)
        w.attachments.push({ itemId: args.itemId, bytes: Buffer.from(args.data, 'base64').length })
        return text('Uploaded', { structuredContent: { attachmentId: `att${w.attachments.length}` } })
      })
      mcp.registerTool('set_preview_url', { inputSchema: { itemId: z.string(), url: z.string(), status: z.enum(['connecting', 'ready', 'unreachable']).optional() } }, async (args) => {
        rec('set_preview_url', args)
        const it = w.items.get(args.itemId)
        if (!it) return text('Not found.', { isError: true })
        if (args.url && !args.url.startsWith('https://')) return text('The preview URL must use https.', { isError: true })
        const sameUrl = !!args.url && it.previewUrl === args.url
        it.previewUrl = args.url || null
        it.previewStatus = args.url ? (args.status ?? null) : null
        // The same URL with a new status only updates the status; a new URL withdraws an approval.
        if (!sameUrl && it.status === 'approved') it.status = 'in_progress'
        it.updatedAt = stamp()
        return text('ok')
      })
      mcp.registerTool(
        'set_feedback_status',
        { inputSchema: { itemId: z.string(), status: z.enum(['new', 'in_progress', 'done', 'dismissed']) } },
        async (args) => {
          rec('set_feedback_status', args)
          if (!w.items.has(args.itemId)) return text('Not found.', { isError: true })
          w.setStatus(args.itemId, args.status)
          return text('ok')
        },
      )
      return mcp
    }
    mcp.registerTool(
      'list_changes',
      { inputSchema: { projectId: z.string(), since: z.number().optional(), cursor: z.string().optional(), limit: z.number().optional() } },
      async (args) => {
        rec('list_changes', args)
        const sorted = fake.changes.filter((c) => c.updatedAt > (args.since ?? 0)).sort((a, b) => a.updatedAt - b.updatedAt)
        const start = args.cursor ? Number(Buffer.from(args.cursor, 'base64url').toString()) : 0
        const limit = args.limit ?? 20
        const entries = sorted.slice(start, start + limit)
        const nextCursor = start + limit < sorted.length ? Buffer.from(String(start + limit)).toString('base64url') : null
        return text('changes', { structuredContent: { entries, nextCursor, ...agentSays() } })
      },
    )
    mcp.registerTool('get_feedback', { inputSchema: { itemId: z.string() } }, async (args) => {
      rec('get_feedback', args)
      if (args.itemId === 'missing') return text('Not found.', { isError: true })
      return {
        content: [
          { type: 'text' as const, text: `# Digest of ${args.itemId}` },
          { type: 'image' as const, data: PNG.toString('base64'), mimeType: 'image/png' },
        ],
      }
    })
    mcp.registerTool(
      'add_comment',
      { inputSchema: COMMENT_INPUT },
      async (args) => {
        rec('add_comment', args)
        return text('Comment c1 posted.', { structuredContent: { commentId: 'c1' } })
      },
    )
    mcp.registerTool('upload_attachment', { inputSchema: { itemId: z.string(), data: z.string() } }, async (args) => {
      rec('upload_attachment', args)
      return text('Uploaded', { structuredContent: { attachmentId: 'att1' } })
    })
    mcp.registerTool('set_preview_url', { inputSchema: { itemId: z.string(), url: z.string(), status: z.enum(['connecting', 'ready', 'unreachable']).optional() } }, async (args) => {
      rec('set_preview_url', args)
      if (args.url && !args.url.startsWith('https://')) return text('The preview URL must use https.', { isError: true })
      return text('ok')
    })
    mcp.registerTool(
      'set_feedback_status',
      { inputSchema: { itemId: z.string(), status: z.enum(['new', 'in_progress', 'done', 'dismissed']) } },
      async (args) => {
        rec('set_feedback_status', args)
        return text('ok')
      },
    )
    return mcp
  }

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', base)
    try {
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
        return json(res, 200, { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ['feedback.read'] })
      }
      if (url.pathname === '/.well-known/oauth-authorization-server') {
        return json(res, 200, {
          issuer: base,
          authorization_endpoint: `${base}/oauth/authorize`,
          token_endpoint: `${base}/oauth/token`,
          registration_endpoint: `${base}/oauth/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        })
      }
      if (url.pathname === '/oauth/register' && req.method === 'POST') {
        const meta = JSON.parse(await readBody(req)) as Record<string, unknown>
        fake.registrations.push(meta)
        const clientId = `client-${randomUUID()}`
        clients.set(clientId, meta.redirect_uris as string[])
        return json(res, 201, { ...meta, client_id: clientId })
      }
      if (url.pathname === '/oauth/authorize') {
        fake.authorizeQueries.push(url.searchParams)
        const q = url.searchParams
        const redirectUri = q.get('redirect_uri') ?? ''
        if (!clients.get(q.get('client_id') ?? '')?.includes(redirectUri)) return json(res, 400, { error: 'bad redirect' })
        if (q.get('code_challenge_method') !== 'S256' || q.get('response_type') !== 'code') return json(res, 400, { error: 'bad request' })
        const code = randomUUID()
        codes.set(code, { challenge: q.get('code_challenge') ?? '', redirectUri })
        const back = new URL(redirectUri)
        back.searchParams.set('code', code)
        back.searchParams.set('state', q.get('state') ?? '')
        return res.writeHead(302, { location: back.toString() }).end()
      }
      if (url.pathname === '/oauth/token' && req.method === 'POST') {
        const p = new URLSearchParams(await readBody(req))
        fake.tokenRequests.push(p)
        const issue = () => {
          const access = `at-${randomUUID()}`
          const refresh = `rt-${randomUUID()}`
          accessTokens.add(access)
          refreshTokens.add(refresh)
          return { access_token: access, refresh_token: refresh, token_type: 'Bearer', expires_in: fake.expiresIn, scope: 'feedback.read feedback.write feedback.collaborate' }
        }
        if (p.get('grant_type') === 'authorization_code') {
          const c = codes.get(p.get('code') ?? '')
          codes.delete(p.get('code') ?? '')
          const verifier = p.get('code_verifier') ?? ''
          if (!c || c.redirectUri !== p.get('redirect_uri') || b64url(createHash('sha256').update(verifier).digest()) !== c.challenge) {
            return json(res, 400, { error: 'invalid_grant' })
          }
          return json(res, 200, issue())
        }
        if (p.get('grant_type') === 'refresh_token') {
          const rt = p.get('refresh_token') ?? ''
          if (fake.failRefresh || !refreshTokens.delete(rt)) return json(res, 400, { error: 'invalid_grant', error_description: 'revoked' })
          return json(res, 200, issue())
        }
        return json(res, 400, { error: 'unsupported_grant_type' })
      }
      if (url.pathname === '/mcp') {
        const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
        if (!bearer || !accessTokens.has(bearer)) {
          return json(res, 401, { error: 'unauthorized' }, {
            'WWW-Authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
          })
        }
        const mcp = buildMcp()
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
        res.on('close', () => void transport.close())
        await mcp.connect(transport)
        const body = req.method === 'POST' ? (JSON.parse(await readBody(req)) as unknown) : undefined
        return await transport.handleRequest(req, res, body)
      }
      res.writeHead(404).end()
    } catch (err) {
      if (!res.headersSent) json(res, 500, { error: String(err) })
    }
  })
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  fake.origin = base
  fake.mcpUrl = `${base}/mcp`
  return fake
}
