import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createFsBlobStore } from '../blobs.ts'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createKysely, openDatabase } from '../db/node-sqlite-adapter.ts'
import { migrateToLatest } from '../db/migrate.ts'
import type { DB } from '../db/schema.ts'
import { attachmentBlobKey } from './image-type.ts'
import { cleanupAttachments } from './cleanup.ts'

const DAY = 24 * 60 * 60 * 1000

describe('cleanupAttachments', () => {
  it('removes old unreferenced uploads, keeps fresh and referenced ones', async () => {
    const db = createKysely<DB>(openDatabase(':memory:'))
    await migrateToLatest(db)
    const blobs = createFsBlobStore(mkdtempSync(join(tmpdir(), 'nooted-att-')))
    await db.insertInto('users').values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@example.com', email_verified: 1, name: 'A', created_at: 1 }).execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'p', public_key: 'pk', retention_days: 90, created_at: 1 }).execute()
    await db
      .insertInto('feedback_items')
      .values({ id: 'f1', project_id: 'p1', client_report_id: 'c', reporter_id: 'u1', note: 'n', url: 'https://x', captured_at: 1, release: null, blob_key: 'k', created_at: 1, updated_at: 1 })
      .execute()
    await db.insertInto('feedback_comments').values({ id: 'cm', item_id: 'f1', author_kind: 'user', author_user_id: 'u1', author_label: 'A', body: 'b', created_at: 1 }).execute()
    const now = 10 * DAY
    const add = async (id: string, commentId: string | null, createdAt: number) => {
      const blob_key = attachmentBlobKey('f1', id)
      await blobs.put(blob_key, new Uint8Array([1]))
      await db.insertInto('comment_attachments').values({ id, item_id: 'f1', grant_id: 'g', comment_id: commentId, blob_key, content_type: 'image/png', size: 1, created_at: createdAt }).execute()
    }
    await add('old', null, now - DAY - 1)
    await add('fresh', null, now - DAY + 1000)
    await add('refd', 'cm', now - 5 * DAY)

    await cleanupAttachments(db, blobs, now)

    const ids = (await db.selectFrom('comment_attachments').select('id').orderBy('id').execute()).map((r) => r.id)
    assert.deepEqual(ids, ['fresh', 'refd'])
    assert.equal(await blobs.get(attachmentBlobKey('f1', 'old')), null)
    assert.notEqual(await blobs.get(attachmentBlobKey('f1', 'fresh')), null)
    assert.notEqual(await blobs.get(attachmentBlobKey('f1', 'refd')), null)
  })
})
