import type { Kysely } from 'kysely'

// Who changed a request's status, and when. Nothing is backfilled: requests from before this have no recorded start.
// The label is a copy, like a comment's author, so it survives the account.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('status_events')
    .addColumn('id', 'integer', (c) => c.primaryKey().autoIncrement())
    .addColumn('item_id', 'text', (c) => c.notNull().references('feedback_items.id').onDelete('cascade'))
    .addColumn('from_status', 'text', (c) => c.notNull())
    .addColumn('to_status', 'text', (c) => c.notNull())
    .addColumn('actor_kind', 'text', (c) => c.notNull())
    .addColumn('actor_label', 'text', (c) => c.notNull())
    // 1 on an approval given while the request had no working preview.
    .addColumn('no_preview', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('created_at', 'integer', (c) => c.notNull())
    .execute()
  await db.schema.createIndex('status_events_item').on('status_events').columns(['item_id', 'id']).execute()
}
