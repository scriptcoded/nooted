import type { Kysely } from 'kysely'

// What the runner is doing for a request right now. Deliberately separate from feedback_items so that
// reporting it never counts as activity on the request.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('agent_activity')
    .addColumn('item_id', 'text', (c) => c.primaryKey().references('feedback_items.id').onDelete('cascade'))
    .addColumn('state', 'text', (c) => c.notNull())
    .addColumn('detail', 'text')
    .addColumn('since', 'integer', (c) => c.notNull())
    .addColumn('heartbeat_at', 'integer', (c) => c.notNull())
    .execute()
}
