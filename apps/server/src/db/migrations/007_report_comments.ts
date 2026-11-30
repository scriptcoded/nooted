import { sql } from 'kysely'
import type { Kysely } from 'kysely'

// A report becomes a kind of comment. The original report of every request turns into the request's first
// comment, and its id EQUALS the request's id (so render caches and the original's blob key stay valid).

/**
 * The backfill: one report comment per request that does not have one yet. Idempotent (the NOT EXISTS guard),
 * and exported so the migration test can run it a second time. The reporter's label falls back to their email,
 * then to 'Reporter' when the user row is gone.
 */
export const BACKFILL_REPORT_COMMENTS = sql`
  INSERT INTO feedback_comments (
    id, item_id, kind, author_kind, author_user_id, author_label, body,
    report_blob_key, capture_count, page_url, captured_at, release, client_report_id, created_at
  )
  SELECT
    i.id, i.id, 'report', 'user', i.reporter_id,
    COALESCE(NULLIF(u.name, ''), NULLIF(u.email, ''), 'Reporter'),
    i.note, i.blob_key, i.capture_count, i.url, i.captured_at, i.release, i.client_report_id, i.created_at
  FROM feedback_items i
  LEFT JOIN users u ON u.id = i.reporter_id
  WHERE NOT EXISTS (SELECT 1 FROM feedback_comments c WHERE c.id = i.id)
`

export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE feedback_comments ADD COLUMN kind TEXT NOT NULL DEFAULT 'comment'`.execute(db)
  await sql`ALTER TABLE feedback_comments ADD COLUMN report_blob_key TEXT`.execute(db)
  await sql`ALTER TABLE feedback_comments ADD COLUMN capture_count INTEGER NOT NULL DEFAULT 0`.execute(db)
  await sql`ALTER TABLE feedback_comments ADD COLUMN page_url TEXT`.execute(db)
  await sql`ALTER TABLE feedback_comments ADD COLUMN captured_at INTEGER`.execute(db)
  await sql`ALTER TABLE feedback_comments ADD COLUMN release TEXT`.execute(db)
  await sql`ALTER TABLE feedback_comments ADD COLUMN client_report_id TEXT`.execute(db)
  await sql`
    CREATE UNIQUE INDEX feedback_comments_client_report_idx
    ON feedback_comments (item_id, client_report_id) WHERE client_report_id IS NOT NULL
  `.execute(db)
  await BACKFILL_REPORT_COMMENTS.execute(db)
}
