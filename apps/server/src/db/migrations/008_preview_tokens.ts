import { sql } from 'kysely'
import type { Kysely } from 'kysely'

// A preview token is an upload token tied to one request (item_id) and one origin (audience_origin).
// Ordinary upload tokens keep both null.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE upload_tokens ADD COLUMN item_id TEXT REFERENCES feedback_items(id) ON DELETE CASCADE`.execute(db)
  await sql`ALTER TABLE upload_tokens ADD COLUMN audience_origin TEXT`.execute(db)
  await sql`ALTER TABLE upload_tokens ADD COLUMN report_count INTEGER NOT NULL DEFAULT 0`.execute(db)
  await sql`CREATE INDEX upload_tokens_audience_origin_idx ON upload_tokens (audience_origin)`.execute(db)
}
