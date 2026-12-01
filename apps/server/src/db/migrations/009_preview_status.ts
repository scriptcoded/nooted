import { sql } from 'kysely'
import type { Kysely } from 'kysely'

// The state of a request's preview link: 'connecting' | 'ready' | 'unreachable'. Null means unknown or no link.
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`ALTER TABLE feedback_items ADD COLUMN preview_status TEXT`.execute(db)
}
