import type { Kysely } from 'kysely'

// The usage limits of a project with the plan's usage as its runner last reported it, and why and until when a
// request's next step is held. A project without a row has the defaults.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('project_agent')
    .addColumn('project_id', 'text', (c) => c.primaryKey().references('projects.id').onDelete('cascade'))
    .addColumn('five_hour_mark', 'integer', (c) => c.notNull())
    .addColumn('ahead_of_pace', 'integer', (c) => c.notNull())
    .addColumn('usage', 'text') // JSON; null while unknown
    .execute()
  await db.schema.alterTable('agent_activity').addColumn('hold_reason', 'text').execute()
  await db.schema.alterTable('agent_activity').addColumn('hold_until', 'integer').execute()
  await db.schema.alterTable('agent_activity').addColumn('run_anyway_at', 'integer').execute()
}
