import type { Kysely } from 'kysely'
import type { BlobStore } from '../blobs.ts'
import type { DB } from '../db/schema.ts'

export const UNREFERENCED_ATTACHMENT_MAX_AGE_MS = 24 * 60 * 60 * 1000

/** Deletes uploads never referenced by a comment within 24 hours, rows and blobs. */
export async function cleanupAttachments(db: Kysely<DB>, blobs: BlobStore, now: number = Date.now()): Promise<void> {
  const stale = await db
    .selectFrom('comment_attachments')
    .select(['id', 'blob_key'])
    .where('comment_id', 'is', null)
    .where('created_at', '<', now - UNREFERENCED_ATTACHMENT_MAX_AGE_MS)
    .execute()
  for (const row of stale) {
    await blobs.delete(row.blob_key)
    await db.deleteFrom('comment_attachments').where('id', '=', row.id).where('comment_id', 'is', null).execute()
  }
}
