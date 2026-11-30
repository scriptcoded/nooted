import { createHash } from 'node:crypto'
import { REPORT_LIMITS } from '@nooted/shared'
import type { Mark } from '@nooted/shared'
import { AGENT_STATUSES } from '@nooted/shared/status'
import { Hono } from 'hono'
import { z } from 'zod'
import type { AppDeps } from '../app.ts'
import { validate } from '../validation.ts'
import type { AuthEnv } from '../auth/middleware.ts'
import { createProjectRepo } from '../projects/repo.ts'
import { nowOf } from '../oauth/shared.ts'
import { createActivityRepo, toView } from './activity-repo.ts'
import { createFeedbackRepo } from './repo.ts'
import { createReportStore } from './report-store.ts'
import type { ReportStore } from './report-store.ts'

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
const commentBody = z.object({ body: z.string().trim().min(1).max(4000) })

export function createFeedbackRoutes(deps: AppDeps, store: ReportStore = createReportStore(deps)) {
  const projects = createProjectRepo(deps.db, deps.blobs)
  const feedback = createFeedbackRepo(deps.db)
  const activityRepo = createActivityRepo(deps.db)
  const notFound = { error: 'not_found' as const }

  async function find(user: AuthEnv['Variables']['user'], projectId: string, itemId: string) {
    if (!(await projects.get(user, projectId))) return null
    return feedback.getForProject(projectId, itemId)
  }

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
      authorKind: r.authorKind,
      authorLabel: r.authorLabel,
      body: r.body,
      createdAt: r.createdAt,
      attachments: byComment.get(r.id) ?? [],
    }))
  }

  return new Hono<AuthEnv>()
    .get('/:id/feedback/:itemId', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const report = await store.loadReport(item)
      let approval: { by: string; at: number } | null = null
      if (item.status === 'approved' && item.approvedBy !== null && item.approvedAt !== null) {
        const u = await deps.db.selectFrom('users').select('name').where('id', '=', item.approvedBy).executeTakeFirst()
        approval = { by: u?.name ?? 'Unknown', at: item.approvedAt }
      }
      const comments = await loadThread(item.id)
      // Not shown for finished requests. `stale` depends on the clock, so the ETag changes when it flips.
      const row = item.status === 'done' || item.status === 'dismissed' ? null : await activityRepo.get(item.id)
      const activity = row ? toView(row, nowOf(deps)) : null
      const base = {
        id: item.id,
        note: item.note,
        url: item.url,
        status: item.status,
        createdAt: item.createdAt,
        capturedAt: item.capturedAt,
        release: item.release,
        reporter: item.reporter,
        updatedAt: item.updatedAt,
        previewUrl: item.previewUrl,
        approval,
        comments,
        activity,
      }
      const body =
        report.kind === 'v2'
          ? {
              ...base,
              device: report.payload.device,
              legacy: false as boolean,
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
          : {
              ...base,
              device: report.device ?? null,
              legacy: true as boolean,
              captures: [] as DetailCapture[],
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
      await feedback.setStatus(c.req.param('id'), item.id, status)
      return c.json({ status })
    })
    .post('/:id/feedback/:itemId/approve', async (c) => {
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const result = await feedback.approve(c.req.param('id'), item.id, c.var.user.id)
      return result === 'ok' ? c.json({ status: 'approved' as const }) : c.json({ error: result }, result === 'not_found' ? 404 : 409)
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
      const comment = await feedback.addComment(c.req.param('id'), item.id, { kind: 'user', userId: user.id, label: user.name }, c.req.valid('json').body)
      if (!comment) return c.json(notFound, 404)
      return c.json({ id: comment.id, authorKind: comment.authorKind, authorLabel: comment.authorLabel, body: comment.body, createdAt: comment.createdAt, attachments: [] }, 201)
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
    .get('/:id/feedback/:itemId/captures/:n/events', async (c) => {
      const n = Number(c.req.param('n'))
      if (!/^\d+$/.test(c.req.param('n')) || n < 1 || n > REPORT_LIMITS.maxCaptures) return c.json(notFound, 404)
      const item = await find(c.var.user, c.req.param('id'), c.req.param('itemId'))
      if (!item) return c.json(notFound, 404)
      const report = await store.loadReport(item)
      const capture = report.kind === 'v2' ? report.payload.captures.find((cap) => cap.n === n) : undefined
      if (!capture) return c.json(notFound, 404)
      c.header('Cache-Control', 'private, max-age=31536000, immutable')
      return c.json(capture.events)
    })
}
