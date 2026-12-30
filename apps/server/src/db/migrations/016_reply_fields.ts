import type { Kysely } from 'kysely'

// The parts of an agent's reply that are shown on their own, which agent and model wrote it, and the title it gives the request.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('feedback_items').addColumn('title', 'text').execute()
  for (const column of ['question', 'options', 'summary', 'agent', 'model']) {
    await db.schema.alterTable('feedback_comments').addColumn(column, 'text').execute()
  }
}
