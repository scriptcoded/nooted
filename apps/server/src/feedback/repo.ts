import type { StatusEvent } from '@nooted/shared/rounds'
import type { ReplyFields, ReplyOption } from '@nooted/shared/agent-reply'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import type { ReportPayload } from '@nooted/shared'
import type { BlobStore } from '../blobs.ts'
import { isFeedbackStatus } from '@nooted/shared/status'
import type { FeedbackStatus } from '@nooted/shared/status'
import type { DB } from '../db/schema.ts'

export type FeedbackListItem = {
  id: string
  note: string
  url: string
  status: string
  createdAt: number
  capturedAt: number
  release: string | null
  captureCount: number
  updatedAt: number
  previewUrl: string | null
  approvedBy: string | null
  approvedAt: number | null
  /** The agent's title for the request, once it has given one. */
  title: string | null
  reporter: { id: string; name: string; email: string }
}

export type PreviewStatus = 'connecting' | 'ready' | 'unreachable'

export type FeedbackItemRecord = FeedbackListItem & { blobKey: string; previewStatus: PreviewStatus | null }

export type CommentAuthor =
  | { kind: 'user'; userId: string; label: string }
  | { kind: 'agent'; userId: string; label: string; grantId?: string }

/**
 * A comment as returned by listComments/getComment/addReportComment. Safe for responses: it never carries the
 * report blob key. `kind` is 'comment' or 'report'. For a report, `body` is the note and the report fields are
 * set (`captureCount` counts captures numbered 1..n within THIS comment). For a plain comment `pageUrl`,
 * `capturedAt`, `release` and `clientReportId` are null and `captureCount` is 0.
 * The request's ORIGINAL report is the comment whose id equals the item id.
 */
export type FeedbackComment = {
  id: string
  itemId: string
  authorKind: string
  authorUserId: string
  authorLabel: string
  body: string
  createdAt: number
  kind: 'comment' | 'report'
  pageUrl: string | null
  capturedAt: number | null
  release: string | null
  captureCount: number
  clientReportId: string | null
  /** An agent's reply fields (see `ReplyFields`), and which agent and model wrote the comment. */
  question: string | null
  options: ReplyOption[] | null
  summary: string | null
  agent: string | null
  model: string | null
}

/**
 * INTERNAL: a report comment with the key of its stored blob. Only routes/mcp code that loads a report may use it
 * (via getReportComment, getOriginalReport, listReportComments); never serialize it into a response.
 */
export type ReportCommentRecord = FeedbackComment & { reportBlobKey: string }

/** The `grant_id` of an image a person uploaded in the console: no OAuth grant id looks like it. */
export const userGrant = (userId: string) => `user:${userId}`

export class AttachmentError extends Error {}

export type CommentAttachment = {
  id: string
  itemId: string
  grantId: string
  commentId: string | null
  blobKey: string
  contentType: string
  size: number
  createdAt: number
}

export type ChangeEntry = {
  id: string
  status: string
  updatedAt: number
  approved: boolean
  previewUrl: string | null
  latestComment: { authorKind: string; createdAt: number } | null
}

/** Who changed a status; `label` is stored as it reads now. */
export type StatusActor = { kind: 'user' | 'agent'; label: string }

export type ApproveResult = 'ok' | 'not_found' | 'invalid_status'

const ITEM_COLUMNS = [
  'feedback_items.id',
  'feedback_items.note',
  'feedback_items.url',
  'feedback_items.status',
  'feedback_items.created_at',
  'feedback_items.captured_at',
  'feedback_items.release',
  'feedback_items.capture_count',
  'feedback_items.updated_at',
  'feedback_items.preview_url',
  'feedback_items.approved_by',
  'feedback_items.approved_at',
  'feedback_items.title',
  'users.id as reporter_id',
  'users.name as reporter_name',
  'users.email as reporter_email',
] as const

type ItemRow = {
  id: string
  note: string
  url: string
  status: string
  created_at: number
  captured_at: number
  release: string | null
  capture_count: number
  updated_at: number
  preview_url: string | null
  approved_by: string | null
  approved_at: number | null
  title: string | null
  reporter_id: string
  reporter_name: string
  reporter_email: string
}

function toListItem(r: ItemRow): FeedbackListItem {
  return {
    id: r.id,
    note: r.note,
    url: r.url,
    status: r.status,
    createdAt: r.created_at,
    capturedAt: r.captured_at,
    release: r.release,
    captureCount: r.capture_count,
    updatedAt: r.updated_at,
    previewUrl: r.preview_url,
    approvedBy: r.approved_by,
    approvedAt: r.approved_at,
    title: r.title,
    reporter: { id: r.reporter_id, name: r.reporter_name, email: r.reporter_email },
  }
}

type AttachmentRow = {
  id: string
  item_id: string
  grant_id: string
  comment_id: string | null
  blob_key: string
  content_type: string
  size: number
  created_at: number
}

type CommentRow = {
  id: string
  item_id: string
  author_kind: string
  author_user_id: string
  author_label: string
  body: string
  created_at: number
  kind: string
  report_blob_key: string | null
  capture_count: number
  page_url: string | null
  captured_at: number | null
  release: string | null
  client_report_id: string | null
  answers?: string | null
  question?: string | null
  options?: string | null
  summary?: string | null
  agent?: string | null
  model?: string | null
}

// Comments from before the reply fields have only answers, which read as options without notes.
const toOptions = (r: CommentRow): ReplyOption[] | null => {
  if (r.options) return JSON.parse(r.options) as ReplyOption[]
  return r.answers ? (JSON.parse(r.answers) as string[]).map((label) => ({ label })) : null
}

const toComment = (r: CommentRow): FeedbackComment => ({
  id: r.id,
  itemId: r.item_id,
  authorKind: r.author_kind,
  authorUserId: r.author_user_id,
  authorLabel: r.author_label,
  body: r.body,
  createdAt: r.created_at,
  kind: r.kind === 'report' ? 'report' : 'comment',
  pageUrl: r.page_url,
  capturedAt: r.captured_at,
  release: r.release,
  captureCount: r.capture_count,
  clientReportId: r.client_report_id,
  question: r.question ?? null,
  options: toOptions(r),
  summary: r.summary ?? null,
  agent: r.agent ?? null,
  model: r.model ?? null,
})

const toReportRecord = (r: CommentRow): ReportCommentRecord | null =>
  r.kind === 'report' && r.report_blob_key ? { ...toComment(r), reportBlobKey: r.report_blob_key } : null

// Oldest first; on equal timestamps the original report (id = item id) comes first, then insertion order.
// Ids are random UUIDs, so they must not decide the order of two things created in the same millisecond;
// SQLite's rowid is the insertion counter.
const COMMENT_ORDER = sql`feedback_comments.id = feedback_comments.item_id`
const COMMENT_TIEBREAK = sql`feedback_comments.rowid`
const ATTACHMENT_TIEBREAK = sql`comment_attachments.rowid`

const toAttachment = (r: AttachmentRow): CommentAttachment => ({
  id: r.id,
  itemId: r.item_id,
  grantId: r.grant_id,
  commentId: r.comment_id,
  blobKey: r.blob_key,
  contentType: r.content_type,
  size: r.size,
  createdAt: r.created_at,
})

/** `now` is injectable so tests can pin the clock. */
export function createFeedbackRepo(db: Kysely<DB>, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now

  // An agent changed the work: any approval no longer applies. Runs inside the caller's transaction.
  async function withdrawApproval(trx: Kysely<DB>, projectId: string, itemId: string, agent: StatusActor): Promise<void> {
    const res = await trx
      .updateTable('feedback_items')
      .set({ status: 'in_progress', approved_by: null, approved_at: null })
      .where('project_id', '=', projectId)
      .where('id', '=', itemId)
      .where('status', '=', 'approved')
      .executeTakeFirst()
    if (Number(res.numUpdatedRows) > 0) await recordStatus(trx, itemId, 'approved', 'in_progress', agent)
  }

  const recordStatus = (trx: Kysely<DB>, itemId: string, from: string, to: string, actor: StatusActor, noPreview = false) =>
    trx
      .insertInto('status_events')
      .values({
        item_id: itemId,
        from_status: from,
        to_status: to,
        actor_kind: actor.kind,
        actor_label: actor.label,
        no_preview: noPreview ? 1 : 0,
        created_at: now(),
      })
      .execute()

  const currentOf = (trx: Kysely<DB>, projectId: string, itemId: string) =>
    trx
      .selectFrom('feedback_items')
      .select(['status', 'preview_url', 'preview_status'])
      .where('project_id', '=', projectId)
      .where('id', '=', itemId)
      .executeTakeFirst()

  const touch = (trx: Kysely<DB>, projectId: string, itemId: string) =>
    trx.updateTable('feedback_items').set({ updated_at: now() }).where('project_id', '=', projectId).where('id', '=', itemId).executeTakeFirst()

  async function getReportComment(itemId: string, commentId: string): Promise<ReportCommentRecord | null> {
    const r = await db.selectFrom('feedback_comments').selectAll().where('item_id', '=', itemId).where('id', '=', commentId).executeTakeFirst()
    return r ? toReportRecord(r) : null
  }

  return {
    /**
     * Returns false when the item is not in the project. Throws on an invalid status, and on `approved`,
     * which only `approve` may set. Leaving `approved` clears the approval record.
     */
    async setStatus(projectId: string, itemId: string, status: FeedbackStatus, actor: StatusActor): Promise<boolean> {
      if (!isFeedbackStatus(status)) throw new Error(`Invalid feedback status: ${String(status)}`)
      if (status === 'approved') throw new Error('Status approved can only be set by approving')
      return db.transaction().execute(async (trx) => {
        const current = await currentOf(trx, projectId, itemId)
        if (!current) return false
        await trx
          .updateTable('feedback_items')
          .set({ status, updated_at: now(), approved_by: null, approved_at: null })
          .where('project_id', '=', projectId)
          .where('id', '=', itemId)
          .execute()
        if (current.status !== status) await recordStatus(trx, itemId, current.status, status, actor)
        // Reopened: what was merged says nothing about the next change. This is the only way out of Done.
        if (current.status === 'done' && status !== 'done') await trx.deleteFrom('deployments').where('item_id', '=', itemId).execute()
        return true
      })
    },

    /** Human approval. Only new and in-progress items can be approved. */
    async approve(projectId: string, itemId: string, userId: string): Promise<ApproveResult> {
      return db.transaction().execute(async (trx) => {
        const current = await currentOf(trx, projectId, itemId)
        if (!current) return 'not_found'
        if (current.status !== 'new' && current.status !== 'in_progress') return 'invalid_status'
        const t = now()
        await trx
          .updateTable('feedback_items')
          .set({ status: 'approved', approved_by: userId, approved_at: t, updated_at: t })
          .where('project_id', '=', projectId)
          .where('id', '=', itemId)
          .execute()
        const user = await trx.selectFrom('users').select('name').where('id', '=', userId).executeTakeFirst()
        // A link whose state was never checked may well have worked, so it isn't called missing.
        const noPreview = !current.preview_url || current.preview_status === 'connecting' || current.preview_status === 'unreachable'
        await recordStatus(trx, itemId, current.status, 'approved', { kind: 'user', label: user?.name || 'Unknown' }, noPreview)
        return 'ok'
      })
    },

    /** Every recorded status change, oldest first. */
    async listStatusEvents(itemId: string): Promise<StatusEvent[]> {
      const rows = await db.selectFrom('status_events').selectAll().where('item_id', '=', itemId).orderBy('id', 'asc').execute()
      return rows.map((r) => ({
        from: r.from_status,
        to: r.to_status,
        by: r.actor_label,
        byKind: r.actor_kind === 'agent' ? 'agent' : 'user',
        at: r.created_at,
        ...(r.no_preview ? { noPreview: true } : {}),
      }))
    },

    /**
     * Adds a comment. Returns null when the item is not in the project. An agent comment withdraws approval
     * in the same transaction; a user comment does not. Attachment ids are linked to the comment and must all be
     * the author's own unreferenced rows of this item, otherwise nothing is written and it throws `AttachmentError`.
     * Only an agent comment has reply fields, whose limits the caller checks; a title among them becomes the request's title.
     */
    async addComment(
      projectId: string,
      itemId: string,
      author: CommentAuthor,
      body: string,
      attachmentIds: string[] = [],
      fields: ReplyFields = {},
    ): Promise<FeedbackComment | null> {
      if (author.kind !== 'agent' && Object.values(fields).some((v) => v !== undefined)) throw new Error('Only agent comments carry reply fields')
      return db.transaction().execute(async (trx) => {
        const comment: FeedbackComment = {
          id: randomUUID(),
          itemId,
          authorKind: author.kind,
          authorUserId: author.userId,
          authorLabel: author.label,
          body,
          createdAt: now(),
          kind: 'comment',
          pageUrl: null,
          capturedAt: null,
          release: null,
          captureCount: 0,
          clientReportId: null,
          question: fields.question ?? null,
          options: fields.options ?? null,
          summary: fields.summary ?? null,
          agent: fields.agent ?? null,
          model: fields.model ?? null,
        }
        const bumped = await touch(trx, projectId, itemId)
        if (Number(bumped.numUpdatedRows) === 0) return null
        await trx
          .insertInto('feedback_comments')
          .values({
            id: comment.id,
            item_id: itemId,
            author_kind: comment.authorKind,
            author_user_id: comment.authorUserId,
            author_label: comment.authorLabel,
            body,
            created_at: comment.createdAt,
            question: comment.question,
            options: comment.options ? JSON.stringify(comment.options) : null,
            summary: comment.summary,
            agent: comment.agent,
            model: comment.model,
          })
          .execute()
        if (fields.title) await trx.updateTable('feedback_items').set({ title: fields.title }).where('id', '=', itemId).execute()
        if (attachmentIds.length > 0) {
          let q = trx
            .updateTable('comment_attachments')
            .set({ comment_id: comment.id })
            .where('id', 'in', attachmentIds)
            .where('item_id', '=', itemId)
            .where('comment_id', 'is', null)
          // Each author attaches only what they uploaded: a person their own, an agent its connection's.
          if (author.kind === 'user') q = q.where('grant_id', '=', userGrant(author.userId))
          else if (author.grantId) q = q.where('grant_id', '=', author.grantId)
          else q = q.where('grant_id', 'not like', 'user:%')
          const res = await q.executeTakeFirst()
          if (Number(res.numUpdatedRows) !== new Set(attachmentIds).size) throw new AttachmentError('Unknown or already used attachment')
        }
        if (author.kind === 'agent') await withdrawApproval(trx, projectId, itemId, author)
        return comment
      })
    },

    /** Oldest first; the original report comment (id = item id) first on equal timestamps. No blob keys. */
    async listComments(itemId: string): Promise<FeedbackComment[]> {
      const rows = await db
        .selectFrom('feedback_comments')
        .selectAll()
        .where('item_id', '=', itemId)
        .orderBy('created_at', 'asc')
        .orderBy(COMMENT_ORDER, 'desc')
        .orderBy(COMMENT_TIEBREAK, 'asc')
        .execute()
      return rows.map(toComment)
    },

    /** One comment of the item (plain or report), or null. No blob key. */
    async getComment(itemId: string, commentId: string): Promise<FeedbackComment | null> {
      const r = await db.selectFrom('feedback_comments').selectAll().where('item_id', '=', itemId).where('id', '=', commentId).executeTakeFirst()
      return r ? toComment(r) : null
    },

    /** INTERNAL (carries the blob key): the report comment, or null when missing or not a report. */
    getReportComment,

    /** INTERNAL (carries the blob key): the original report, i.e. the comment whose id equals the item id. */
    async getOriginalReport(itemId: string): Promise<ReportCommentRecord | null> {
      return getReportComment(itemId, itemId)
    },

    /** INTERNAL (carries the blob key): all report comments of the item, oldest first, the original first. */
    async listReportComments(itemId: string): Promise<ReportCommentRecord[]> {
      const rows = await db
        .selectFrom('feedback_comments')
        .selectAll()
        .where('item_id', '=', itemId)
        .where('kind', '=', 'report')
        .orderBy('created_at', 'asc')
        .orderBy(COMMENT_ORDER, 'desc')
        .orderBy(COMMENT_TIEBREAK, 'asc')
        .execute()
      return rows.flatMap((r) => toReportRecord(r) ?? [])
    },

    /**
     * Adds a later report comment (the original is created by ingest). `report.compressed` is the uploaded gzip body
     * and is stored unchanged at `projects/<projectId>/reports/<commentId>.json.gz`. Returns null when the item is not
     * in the project, and the EXISTING comment (nothing stored) when `(item, payload.clientReportId)` was already added.
     * Like any comment by a person it bumps the item's updated_at and leaves status and approval alone.
     * The blob is removed again when the database write fails.
     */
    async addReportComment(
      projectId: string,
      itemId: string,
      reporter: { id: string; name: string },
      report: { payload: ReportPayload; compressed: Uint8Array },
      deps: { blobs: BlobStore },
      /** Runs inside the insert's transaction, before the comment is stored; throwing aborts it (and removes the blob). */
      hooks: { inTransaction?: (trx: Kysely<DB>) => Promise<void> } = {},
    ): Promise<FeedbackComment | null> {
      const inProject = await db.selectFrom('feedback_items').select('id').where('project_id', '=', projectId).where('id', '=', itemId).executeTakeFirst()
      if (!inProject) return null
      const { payload } = report
      const findExisting = async () => {
        const r = await db
          .selectFrom('feedback_comments')
          .selectAll()
          .where('item_id', '=', itemId)
          .where('client_report_id', '=', payload.clientReportId)
          .executeTakeFirst()
        return r ? toComment(r) : null
      }
      const existing = await findExisting()
      if (existing) return existing

      const id = randomUUID()
      const blobKey = `projects/${projectId}/reports/${id}.json.gz`
      await deps.blobs.put(blobKey, report.compressed)
      try {
        return await db.transaction().execute(async (trx) => {
          const bumped = await touch(trx, projectId, itemId)
          if (Number(bumped.numUpdatedRows) === 0) {
            await deps.blobs.delete(blobKey)
            return null
          }
          await hooks.inTransaction?.(trx)
          const row: CommentRow = {
            id,
            item_id: itemId,
            author_kind: 'user',
            author_user_id: reporter.id,
            author_label: reporter.name,
            body: payload.note,
            created_at: now(),
            kind: 'report',
            report_blob_key: blobKey,
            capture_count: payload.captures.length,
            page_url: payload.url,
            captured_at: payload.capturedAt,
            release: payload.release ?? null,
            client_report_id: payload.clientReportId,
          }
          await trx.insertInto('feedback_comments').values(row).execute()
          return toComment(row)
        })
      } catch (error) {
        await deps.blobs.delete(blobKey)
        if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
          const winner = await findExisting()
          if (winner) return winner
        }
        throw error
      }
    },

    /** Records an uploaded blob, not yet referenced by a comment. Does not bump the item (nothing visible changed). */
    async createAttachment(a: { id?: string; itemId: string; grantId: string; blobKey: string; contentType: string; size: number }): Promise<CommentAttachment> {
      const row: CommentAttachment = { commentId: null, createdAt: now(), ...a, id: a.id ?? randomUUID() }
      await db
        .insertInto('comment_attachments')
        .values({
          id: row.id,
          item_id: row.itemId,
          grant_id: row.grantId,
          comment_id: null,
          blob_key: row.blobKey,
          content_type: row.contentType,
          size: row.size,
          created_at: row.createdAt,
        })
        .execute()
      return row
    },

    async getAttachment(itemId: string, attachmentId: string): Promise<CommentAttachment | null> {
      const r = await db.selectFrom('comment_attachments').selectAll().where('item_id', '=', itemId).where('id', '=', attachmentId).executeTakeFirst()
      return r ? toAttachment(r) : null
    },

    /** Attachments referenced by comments, oldest first. */
    async listAttachments(itemId: string): Promise<CommentAttachment[]> {
      const rows = await db
        .selectFrom('comment_attachments')
        .selectAll()
        .where('item_id', '=', itemId)
        .where('comment_id', 'is not', null)
        .orderBy('created_at', 'asc')
        .orderBy(ATTACHMENT_TIEBREAK, 'asc')
        .execute()
      return rows.map(toAttachment)
    },

    /** Links unreferenced attachments of the item to a comment. Returns how many were linked. */
    async markReferenced(itemId: string, commentId: string, attachmentIds: string[]): Promise<number> {
      if (attachmentIds.length === 0) return 0
      const res = await db
        .updateTable('comment_attachments')
        .set({ comment_id: commentId })
        .where('id', 'in', attachmentIds)
        .where('item_id', '=', itemId)
        .where('comment_id', 'is', null)
        .executeTakeFirst()
      return Number(res.numUpdatedRows)
    },

    /** Agent mutation: sets or clears (null) the preview URL. Withdraws approval. Returns false when not in the project. */
    async setPreviewUrl(projectId: string, itemId: string, previewUrl: string | null, status: PreviewStatus | null, agent: StatusActor): Promise<boolean> {
      return db.transaction().execute(async (trx) => {
        const cur = await trx
          .selectFrom('feedback_items')
          .select('preview_url')
          .where('project_id', '=', projectId)
          .where('id', '=', itemId)
          .executeTakeFirst()
        if (!cur) return false
        // Same link, only the status differs: runner housekeeping. No activity, no approval withdrawal.
        if (previewUrl !== null && cur.preview_url === previewUrl) {
          await trx
            .updateTable('feedback_items')
            .set({ preview_status: status })
            .where('project_id', '=', projectId)
            .where('id', '=', itemId)
            .execute()
          return true
        }
        const res = await trx
          .updateTable('feedback_items')
          .set({ preview_url: previewUrl, preview_status: previewUrl === null ? null : status, updated_at: now() })
          .where('project_id', '=', projectId)
          .where('id', '=', itemId)
          .executeTakeFirst()
        if (Number(res.numUpdatedRows) === 0) return false
        await withdrawApproval(trx, projectId, itemId, agent)
        return true
      })
    },

    /** Activity feed: items with updated_at > since, ordered (updated_at, id) ascending, keyset-paged. */
    async listChanges(
      projectId: string,
      opts: { since: number; limit: number; after?: { updatedAt: number; id: string } },
    ): Promise<{ entries: ChangeEntry[]; hasMore: boolean }> {
      let q = db
        .selectFrom('feedback_items')
        .select(['id', 'status', 'updated_at', 'preview_url'])
        .where('project_id', '=', projectId)
        .where('updated_at', '>', opts.since)
      const after = opts.after
      if (after) {
        q = q.where((eb) =>
          eb.or([
            eb('updated_at', '>', after.updatedAt),
            eb.and([eb('updated_at', '=', after.updatedAt), eb('id', '>', after.id)]),
          ]),
        )
      }
      const rows = await q.orderBy('updated_at', 'asc').orderBy('id', 'asc').limit(opts.limit + 1).execute()
      const page = rows.slice(0, opts.limit)
      const latest = new Map<string, { authorKind: string; createdAt: number }>()
      if (page.length > 0) {
        const comments = await db
          .selectFrom('feedback_comments')
          .select(['item_id', 'author_kind', 'created_at', 'id'])
          .where('item_id', 'in', page.map((r) => r.id))
          .orderBy('created_at', 'asc')
          .orderBy(COMMENT_ORDER, 'desc')
          .orderBy(COMMENT_TIEBREAK, 'asc')
          .execute()
        for (const c of comments) latest.set(c.item_id, { authorKind: c.author_kind, createdAt: c.created_at })
      }
      return {
        hasMore: rows.length > opts.limit,
        entries: page.map((r) => ({
          id: r.id,
          status: r.status,
          updatedAt: r.updated_at,
          approved: r.status === 'approved',
          previewUrl: r.preview_url,
          latestComment: latest.get(r.id) ?? null,
        })),
      }
    },

    async findByClientReportId(projectId: string, clientReportId: string): Promise<string | null> {
      const row = await db
        .selectFrom('feedback_items')
        .select('id')
        .where('project_id', '=', projectId)
        .where('client_report_id', '=', clientReportId)
        .executeTakeFirst()
      return row?.id ?? null
    },

    // Keyset-paged, newest first (created_at desc, id desc). Never selects blob_key.
    async listPage(
      projectId: string,
      opts: { status?: FeedbackStatus; limit: number; after?: { createdAt: number; id: string } },
    ): Promise<{ items: FeedbackListItem[]; hasMore: boolean }> {
      let q = db
        .selectFrom('feedback_items')
        .innerJoin('users', 'users.id', 'feedback_items.reporter_id')
        .select([...ITEM_COLUMNS])
        .where('feedback_items.project_id', '=', projectId)
      if (opts.status) q = q.where('feedback_items.status', '=', opts.status)
      const after = opts.after
      if (after) {
        q = q.where((eb) =>
          eb.or([
            eb('feedback_items.created_at', '<', after.createdAt),
            eb.and([eb('feedback_items.created_at', '=', after.createdAt), eb('feedback_items.id', '<', after.id)]),
          ]),
        )
      }
      const rows = await q
        .orderBy('feedback_items.created_at', 'desc')
        .orderBy('feedback_items.id', 'desc')
        .limit(opts.limit + 1)
        .execute()
      return {
        hasMore: rows.length > opts.limit,
        items: rows.slice(0, opts.limit).map(toListItem),
      }
    },

    /** The project an item belongs to, for lookups by item id alone. */
    async findProjectId(itemId: string): Promise<string | null> {
      const row = await db.selectFrom('feedback_items').select('project_id').where('id', '=', itemId).executeTakeFirst()
      return row?.project_id ?? null
    },

    // Newest first. Never selects blob_key.
    async listForProject(projectId: string): Promise<FeedbackListItem[]> {
      const rows = await db
        .selectFrom('feedback_items')
        .innerJoin('users', 'users.id', 'feedback_items.reporter_id')
        .select([...ITEM_COLUMNS])
        .where('feedback_items.project_id', '=', projectId)
        .orderBy('feedback_items.created_at', 'desc')
        .orderBy('feedback_items.id', 'desc')
        .execute()
      return rows.map(toListItem)
    },

    // Internal: includes blob_key, which must never reach a response.
    async getForProject(projectId: string, itemId: string): Promise<FeedbackItemRecord | null> {
      const r = await db
        .selectFrom('feedback_items')
        .innerJoin('users', 'users.id', 'feedback_items.reporter_id')
        .select([...ITEM_COLUMNS, 'feedback_items.blob_key', 'feedback_items.preview_status'])
        .where('feedback_items.project_id', '=', projectId)
        .where('feedback_items.id', '=', itemId)
        .executeTakeFirst()
      if (!r) return null
      return { ...toListItem(r), blobKey: r.blob_key, previewStatus: (r.preview_status as PreviewStatus | null) ?? null }
    },
  }
}
