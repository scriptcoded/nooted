import { randomUUID } from 'node:crypto'
import { gunzip } from 'node:zlib'
import { promisify } from 'node:util'
import { REPORT_LIMITS, ReportPayload } from '@nooted/shared'
import type { Kysely } from 'kysely'
import type { BlobStore } from '../blobs.ts'
import type { DB } from '../db/schema.ts'
import { createFeedbackRepo } from './repo.ts'

const gunzipAsync = promisify(gunzip)

export type IngestResult =
  | { ok: true; status: 200 | 201; id: string; commentId?: string }
  | { ok: false; status: 404; error: 'not_found' }
  | { ok: false; status: 429; error: 'too_many_reports' }
  | { ok: false; status: 400 | 413; error: 'invalid_gzip' | 'invalid_json' | 'payload_too_large' }
  | { ok: false; status: 400; error: 'invalid_report'; issues: { path: string; message: string }[] }

function isTooLarge(error: unknown): boolean {
  const e = error as { code?: string; name?: string }
  return e instanceof RangeError || e?.code === 'ERR_BUFFER_TOO_LARGE'
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message)
}

export const MAX_REPORTS_PER_PREVIEW_TOKEN = 50

class TooManyReports extends Error {}

type Parsed = { ok: true; report: ReportPayload } | Extract<IngestResult, { ok: false }>

async function parseReport(compressed: Uint8Array): Promise<Parsed> {
  let raw: Buffer
  try {
    raw = await gunzipAsync(compressed, { maxOutputLength: REPORT_LIMITS.maxDecompressedBytes })
  } catch (error) {
    if (isTooLarge(error)) return { ok: false, status: 413, error: 'payload_too_large' }
    return { ok: false, status: 400, error: 'invalid_gzip' }
  }

  let json: unknown
  try {
    json = JSON.parse(raw.toString('utf8'))
  } catch {
    return { ok: false, status: 400, error: 'invalid_json' }
  }

  const parsed = ReportPayload.safeParse(json)
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_report',
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
    }
  }
  return { ok: true, report: parsed.data }
}

// A report sent with a preview token: a report comment on the token's request, as the member it was issued to.
// Idempotent by (request, client report id); a retry does not count against the token's cap.
async function ingestPreviewReport(
  deps: { db: Kysely<DB>; blobs: BlobStore },
  upload: { userId: string; projectId: string; tokenId: string; itemId: string },
  payload: ReportPayload,
  compressed: Uint8Array,
): Promise<IngestResult> {
  const repo = createFeedbackRepo(deps.db)
  const member = await deps.db.selectFrom('users').select(['name', 'email']).where('id', '=', upload.userId).executeTakeFirst()
  const reporter = { id: upload.userId, name: member?.name || member?.email || 'Reporter' }
  const known = await deps.db
    .selectFrom('feedback_comments')
    .select('id')
    .where('item_id', '=', upload.itemId)
    .where('client_report_id', '=', payload.clientReportId)
    .executeTakeFirst()
  if (known) return { ok: true, status: 200, id: upload.itemId, commentId: known.id }
  try {
    const comment = await repo.addReportComment(upload.projectId, upload.itemId, reporter, { payload, compressed }, { blobs: deps.blobs }, {
      // Conditional update in the comment's own transaction: race-safe, and a rolled-back insert does not count.
      inTransaction: async (trx) => {
        const bumped = await trx
          .updateTable('upload_tokens')
          .set((eb) => ({ report_count: eb('report_count', '+', 1) }))
          .where('id', '=', upload.tokenId)
          .where('report_count', '<', MAX_REPORTS_PER_PREVIEW_TOKEN)
          .executeTakeFirst()
        if (Number(bumped.numUpdatedRows) === 0) throw new TooManyReports()
      },
    })
    if (!comment) return { ok: false, status: 404, error: 'not_found' }
    // addReportComment answers with the existing comment when a concurrent retry won; both look the same to the caller.
    return { ok: true, status: 201, id: upload.itemId, commentId: comment.id }
  } catch (error) {
    if (error instanceof TooManyReports) return { ok: false, status: 429, error: 'too_many_reports' }
    throw error
  }
}

export async function ingestReport(
  deps: { db: Kysely<DB>; blobs: BlobStore },
  upload: { userId: string; projectId: string; tokenId?: string; itemId?: string | null },
  compressed: Uint8Array,
): Promise<IngestResult> {
  const parsed = await parseReport(compressed)
  if (!parsed.ok) return parsed
  const report = parsed.report
  if (upload.itemId && upload.tokenId) return ingestPreviewReport(deps, { ...upload, tokenId: upload.tokenId, itemId: upload.itemId }, report, compressed)

  const repo = createFeedbackRepo(deps.db)
  const existing = await repo.findByClientReportId(upload.projectId, report.clientReportId)
  if (existing) return { ok: true, status: 200, id: existing }

  const id = randomUUID()
  const blobKey = `projects/${upload.projectId}/reports/${id}.json.gz`
  await deps.blobs.put(blobKey, compressed)
  const createdAt = Date.now()
  try {
    // One transaction: the request and its first report comment (whose id is the request's id).
    await deps.db.transaction().execute(async (trx) => {
      const reporter = await trx.selectFrom('users').select(['name', 'email']).where('id', '=', upload.userId).executeTakeFirst()
      await trx
        .insertInto('feedback_items')
        .values({
          id,
          project_id: upload.projectId,
          client_report_id: report.clientReportId,
          reporter_id: upload.userId,
          note: report.note,
          url: report.url,
          captured_at: report.capturedAt,
          release: report.release ?? null,
          blob_key: blobKey,
          capture_count: report.captures.length,
          created_at: createdAt,
          updated_at: createdAt,
        })
        .execute()
      await trx
        .insertInto('feedback_comments')
        .values({
          id,
          item_id: id,
          kind: 'report',
          author_kind: 'user',
          author_user_id: upload.userId,
          author_label: reporter?.name || reporter?.email || 'Reporter',
          body: report.note,
          report_blob_key: blobKey,
          capture_count: report.captures.length,
          page_url: report.url,
          captured_at: report.capturedAt,
          release: report.release ?? null,
          client_report_id: report.clientReportId,
          created_at: createdAt,
        })
        .execute()
    })
  } catch (error) {
    await deps.blobs.delete(blobKey)
    if (isUniqueViolation(error)) {
      const winner = await repo.findByClientReportId(upload.projectId, report.clientReportId)
      if (winner) return { ok: true, status: 200, id: winner }
    }
    throw error
  }
  return { ok: true, status: 201, id }
}
