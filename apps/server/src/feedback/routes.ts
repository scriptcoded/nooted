import { createHash, randomUUID } from 'node:crypto'
import { REPORT_LIMITS } from '@nooted/shared'
import type { Mark } from '@nooted/shared'
import { AGENT_STATUSES } from '@nooted/shared/status'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import type { AppDeps } from '../app.ts'
import { validate } from '../validation.ts'
import type { AuthEnv } from '../auth/middleware.ts'
import { issuePreviewToken } from '../sdk/tokens.ts'
import { createPauseRepo } from '../projects/pause-repo.ts'
import { createAgentRepo } from '../projects/agent-repo.ts'
import { createProjectRepo } from '../projects/repo.ts'
import { nowOf } from '../oauth/shared.ts'
import { createActivityRepo, toView } from './activity-repo.ts'
import { createDeploymentRepo } from './deployment-repo.ts'
import { AttachmentError, createFeedbackRepo, userGrant } from './repo.ts'
import { attachmentBlobKey, MAX_ATTACHMENT_BYTES, MAX_COMMENT_ATTACHMENTS, sniffImageType } from './image-type.ts'
import { createReportStore } from './report-store.ts'
import type { LoadedReport, ReportStore } from './report-store.ts'

type DetailCapture = {
  n: number
  url: string
  capturedAt: number
  viewport: { width: number; height: number }
  scroll: { x: number; y: number }
  demo: boolean
  durationMs: number
  marks: Mark[]
}

// Mounted inside the projects router, which has already required a session.
const statusBody = z.object({ status: z.enum(AGENT_STATUSES) })
const commentBody = z.object({ body: z.string().trim().min(1).max(4000), attachmentIds: z.array(z.string()).max(MAX_COMMENT_ATTACHMENTS).optional() })

const imageLimit = bodyLimit({ maxSize: MAX_ATTACHMENT_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

export function createFeedbackRoutes(deps: AppDeps, store: ReportStore = createReportStore(deps)) {
  const projects = createProjectRepo(deps.db, deps.blobs)
  const feedback = createFeedbackRepo(deps.db)
  const activityRepo = createActivityRepo(deps.db, { now: () => nowOf(deps) })
  const deployments = createDeploymentRepo(deps.db)
  const pause = createPauseRepo(deps.db)
  const agent = createAgentRepo(deps.db)

  /** Whether "Continue with Claude" can be pressed ('offered', admins only) or has been ('on'). */
  async function claudeChoice(user: { isAdmin: boolean }, projectId: string, item: { id: string; status: string }): Promise<'offered' | 'on' | null> {
    if (item.status === 'done' || item.status === 'dismissed') return null
    const { provider } = await projects.agentChoice(projectId)
    if (provider !== 'opencode_go') return null
    if (await agent.onClaude(item.id)) return 'on'
    // Without a Go key the runner uses Claude already.
    if (!user.isAdmin || item.status === 'approved' || (await agent.get(projectId)).go?.key === 'missing') return null
    return 'offered'
  }
  const notFound = { error: 'not_found' as const }

  async function find(user: AuthEnv['Variables']['user'], projectId: string, itemId: string) {
    if (!(await projects.get(user, projectId))) return null
    return feedback.getForProject(projectId, itemId)
  }

  function summarize(report: LoadedReport): { device: unknown; legacy: boolean; captures: DetailCapture[] } {
    if (report.kind === 'v2') {
      return {
        device: report.payload.device,
        legacy: false,
        captures: report.payload.captures.map((cap) => ({
          n: cap.n,
          url: cap.url,
          capturedAt: cap.capturedAt,
          viewport: cap.viewport,
          scroll: cap.scroll,
          demo: cap.demo,
          durationMs: Math.max(0, cap.events[cap.events.length - 1]!.timestamp - cap.events[0]!.timestamp),
          marks: cap.marks,
        })),
      }
    }
    return { device: report.device ?? null, legacy: true, captures: [] }
  }

  /** Plain fields of every comment, oldest first (the original report first). Report comments carry no report object here. */
  async function loadThread(itemId: string) {
    const [rows, atts] = await Promise.all([feedback.listComments(itemId), feedback.listAttachments(itemId)])
    const byComment = new Map<string, { id: string; n: number; contentType: string }[]>()
    for (const a of atts) {
      const list = byComment.get(a.commentId!) ?? []
      list.push({ id: a.id, n: list.length + 1, contentType: a.contentType })
      byComment.set(a.commentId!, list)
    }
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      authorKind: r.authorKind,
      authorLabel: r.authorLabel,
      body: r.body,
      createdAt: r.createdAt,
      attachments: byComment.get(r.id) ?? [],
      question: r.question,
      options: r.options,
      summary: r.summary,
      agent: r.agent,
      model: r.model,
    }))
  }

  /** The detail's thread: report comments get `report` (or `report: null, reportUnavailable: true` when their blob cannot be read). */
  async function loadDetailThread(itemId: string) {
    const [thread, reports] = await Promise.all([loadThread(itemId), feedback.listReportComments(itemId)])
    const records = new Map(reports.map((r) => [r.id, r]))
    return Promise.all(
      thread.map(async (plain) => {
        if (plain.kind !== 'report') return plain
        const rec = records.get(plain.id)
        try {
          if (!rec) throw new Error('Report comment has no blob key')
          const loaded = summarize(await store.loadReport({ id: rec.id, blobKey: rec.reportBlobKey }))
          return { ...plain, report: { url: rec.pageUrl, capturedAt: rec.capturedAt, release: rec.release, ...loaded } }
        } catch (error) {
          console.error(`Report of comment ${plain.id} (item ${itemId}) is unavailable`, error)
          return { ...plain, report: null, reportUnavailable: true as const }
        }
      }),
    )
  }

  return new Hono<AuthEnv>()
    .get('/:id/feedback/:itemId', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      let approval: { by: string; at: number } | null = null
      if (item.status === 'approved' && item.approvedBy !== null && item.approvedAt !== null) {
        const u = await deps.db.selectFrom('users').select('name').where('id', '=', item.approvedBy).executeTakeFirst()
        approval = { by: u?.name ?? 'Unknown', at: item.approvedAt }
      }
      const [comments, history] = await Promise.all([loadDetailThread(item.id), feedback.listStatusEvents(item.id)])
      // Not shown for finished requests. `stale` depends on the clock, so the ETag changes when it flips.
      const row = item.status === 'done' || item.status === 'dismissed' ? null : await activityRepo.get(item.id)
      const activity = row ? toView(row, nowOf(deps)) : null
      const deployment = (await deployments.forItems([item.id])).get(item.id) ?? null
      const body = {
        id: item.id,
        note: item.note,
        title: item.title,
        url: item.url,
        status: item.status,
        createdAt: item.createdAt,
        capturedAt: item.capturedAt,
        release: item.release,
        reporter: item.reporter,
        updatedAt: item.updatedAt,
        previewUrl: item.previewUrl,
        previewStatus: item.previewUrl ? item.previewStatus : null,
        approval,
        comments,
        history,
        activity,
        deployment,
        claude: await claudeChoice(c.var.user, c.req.param('id'), item),
      }
      const etag = `"${createHash('sha1').update(JSON.stringify(body)).digest('base64url')}"`
      c.header('Cache-Control', 'private, no-cache')
      c.header('ETag', etag)
      if (c.req.header('if-none-match') === etag) return c.body(null, 304)
      return c.json(body)
    })
    .patch('/:id/feedback/:itemId', validate('json', statusBody), async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const { status } = c.req.valid('json')
      await feedback.setStatus(c.req.param('id'), item.id, status, { kind: 'user', label: c.var.user.name || 'Unknown' })
      return c.json({ status })
    })
    .post('/:id/feedback/:itemId/approve', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const result = await feedback.approve(c.req.param('id'), item.id, c.var.user.id)
      return result === 'ok' ? c.json({ status: 'approved' as const }) : c.json({ error: result }, result === 'not_found' ? 404 : 409)
    })
    // A person's decision only: there is no agent tool for this.
    .post('/:id/feedback/:itemId/run-anyway', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      if (!c.var.user.isAdmin) return c.json({ error: 'forbidden' as const }, 403)
      // A pause isn't run past: an admin who wants the step resumes.
      if (await pause.get()) return c.json({ error: 'paused' as const }, 409)
      const finished = item.status === 'done' || item.status === 'dismissed'
      if (finished || !(await activityRepo.runAnyway(item.id))) return c.json({ error: 'not_held' as const }, 409)
      return c.body(null, 204)
    })
    // A person's decision only, like "Run anyway". The comment is what makes the runner act.
    .post('/:id/feedback/:itemId/continue-with-claude', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const user = c.var.user
      if (!user.isAdmin) return c.json({ error: 'forbidden' as const }, 403)
      if ((await claudeChoice(user, c.req.param('id'), item)) !== 'offered') return c.json({ error: 'not_offered' as const }, 409)
      await agent.continueWithClaude(item.id, nowOf(deps))
      await feedback.addComment(c.req.param('id'), item.id, { kind: 'user', userId: user.id, label: user.name }, 'Continue with Claude.')
      return c.body(null, 204)
    })
    .post('/:id/feedback/:itemId/preview-token', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      if (item.status === 'done' || item.status === 'dismissed') return c.json({ error: 'request_finished' as const }, 409)
      if (item.previewUrl && item.previewStatus === 'connecting') return c.json({ error: 'preview_connecting' as const }, 409)
      let preview: URL | null = null
      try {
        preview = item.previewUrl ? new URL(item.previewUrl) : null
      } catch {
        preview = null
      }
      if (!preview || preview.protocol !== 'https:') return c.json({ error: 'no_preview' as const }, 409)
      preview.hash = ''
      const { token, expiresAt } = await issuePreviewToken(deps.db, {
        userId: c.var.user.id,
        projectId: c.req.param('id'),
        itemId: item.id,
        audienceOrigin: preview.origin,
      })
      c.header('Cache-Control', 'no-store')
      return c.json({ url: `${preview.href}#nooted=${token}`, expiresAt }, 200)
    })
    .get('/:id/feedback/:itemId/comments', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      return c.json({ comments: await loadThread(item.id) })
    })
    .post('/:id/feedback/:itemId/comments', validate('json', commentBody), async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const user = c.var.user
      const { body, attachmentIds } = c.req.valid('json')
      let comment
      try {
        comment = await feedback.addComment(c.req.param('id'), item.id, { kind: 'user', userId: user.id, label: user.name }, body, attachmentIds)
      } catch (error) {
        if (error instanceof AttachmentError) return c.json({ error: 'invalid_attachment' as const }, 400)
        throw error
      }
      if (!comment) return c.json(notFound, 404)
      const added = (await loadThread(item.id)).find((t) => t.id === comment.id)!
      return c.json(added, 201)
    })
    // The body is the image's bytes. An image/* type can't be sent cross-site without a preflight.
    .post('/:id/feedback/:itemId/attachments', imageLimit, async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const unsupported = () => c.json({ error: 'unsupported_type' as const }, 415)
      if (!c.req.header('content-type')?.startsWith('image/')) return unsupported()
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      // What the bytes are, whatever the header says.
      const contentType = sniffImageType(bytes)
      if (!contentType) return unsupported()
      const id = randomUUID()
      const blobKey = attachmentBlobKey(item.id, id)
      await deps.blobs.put(blobKey, bytes)
      try {
        await feedback.createAttachment({ id, itemId: item.id, grantId: userGrant(c.var.user.id), blobKey, contentType, size: bytes.length })
      } catch (error) {
        await deps.blobs.delete(blobKey)
        throw error
      }
      return c.json({ id, contentType }, 201)
    })
    .get('/:id/feedback/:itemId/attachments/:attId', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const att = await feedback.getAttachment(item.id, c.req.param('attId'))
      if (!att || att.commentId === null) return c.json(notFound, 404)
      const bytes = await deps.blobs.get(att.blobKey)
      if (!bytes) return c.json(notFound, 404)
      c.header('Content-Type', att.contentType)
      c.header('X-Content-Type-Options', 'nosniff')
      c.header('Cache-Control', 'private, max-age=31536000, immutable')
      return c.body(bytes as Uint8Array<ArrayBuffer>)
    })
    .get('/:id/feedback/:itemId/comments/:commentId/captures/:n/events', async (c) => {
      const n = Number(c.req.param('n'))
      if (!/^\d+$/.test(c.req.param('n')) || n < 1 || n > REPORT_LIMITS.maxCaptures) return c.json(notFound, 404)
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const comment = await feedback.getReportComment(item.id, c.req.param('commentId'))
      if (!comment) return c.json(notFound, 404)
      let report: LoadedReport
      try {
        report = await store.loadReport({ id: comment.id, blobKey: comment.reportBlobKey })
      } catch (error) {
        console.error(`Report of comment ${comment.id} (item ${item.id}) is unavailable`, error)
        return c.json(notFound, 404)
      }
      const capture = report.kind === 'v2' ? report.payload.captures.find((cap) => cap.n === n) : undefined
      if (!capture) return c.json(notFound, 404)
      c.header('Cache-Control', 'private, max-age=31536000, immutable')
      return c.json(capture.events)
    })
}
