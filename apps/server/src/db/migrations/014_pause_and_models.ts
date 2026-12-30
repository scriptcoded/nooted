import { sql, type Kysely } from 'kysely'

// The models of a project's agent steps, and the pause of all agent work: at most one row, which is there while paused.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('projects').addColumn('triage_model', 'text', (c) => c.notNull().defaultTo('sonnet')).execute()
  await db.schema.alterTable('projects').addColumn('work_model', 'text', (c) => c.notNull().defaultTo('opus')).execute()
  await db.schema
    .createTable('agent_pause')
    .addColumn('id', 'integer', (c) => c.primaryKey().check(sql`id = 1`))
    .addColumn('paused_by', 'text', (c) => c.notNull()) // the admin's name as it was then
    .addColumn('paused_at', 'integer', (c) => c.notNull())
    .execute()
}
