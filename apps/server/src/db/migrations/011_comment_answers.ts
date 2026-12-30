import type { Kysely } from 'kysely'

// The answers an agent suggests with a comment: a JSON array of strings, null when there are none.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('feedback_comments').addColumn('answers', 'text').execute()
}
