import type { Kysely } from 'kysely'

// Which provider a project's agent works on, its models on OpenCode Go, what the runner says about its Go key and
// usage, and the requests an admin has continued with Claude. Existing projects move to Go with the defaults.
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema.alterTable('projects').addColumn('provider', 'text', (c) => c.notNull().defaultTo('opencode_go')).execute()
  await db.schema.alterTable('projects').addColumn('go_triage_model', 'text', (c) => c.notNull().defaultTo('deepseek-v4.1-flash')).execute()
  await db.schema.alterTable('projects').addColumn('go_work_model', 'text', (c) => c.notNull().defaultTo('deepseek-v4.1-flash')).execute()
  await db.schema.alterTable('project_agent').addColumn('go', 'text').execute() // JSON of { key, usage }; null until a runner says
  await db.schema.alterTable('feedback_items').addColumn('claude_at', 'integer').execute()
}
