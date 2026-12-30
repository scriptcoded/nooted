import type { Kysely } from 'kysely'

// Where a released request's merge is running. Apart from feedback_items, so that nothing here changes its status
// or activity time.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('deployments')
    .addColumn('item_id', 'text', (c) => c.primaryKey().references('feedback_items.id').onDelete('cascade'))
    .addColumn('merge_commit', 'text', (c) => c.notNull())
    .addColumn('merged_at', 'integer', (c) => c.notNull())
    .addColumn('release', 'text') // 'github_release' | 'push_to_main'; null until first reported
    .addColumn('dev_live', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('dev_live_at', 'integer') // first time only
    .addColumn('production_live', 'integer', (c) => c.notNull().defaultTo(0))
    .addColumn('production_live_at', 'integer') // first time only
    .execute()
}
