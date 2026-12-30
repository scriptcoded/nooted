import { DEFAULT_USAGE_SETTINGS } from '@nooted/shared/usage'
import type { GoKeyState, GoUsage, Usage, UsageSettings } from '@nooted/shared/usage'
import type { Kysely } from 'kysely'
import type { DB } from '../db/schema.ts'

/** What a runner says about OpenCode Go: whether it has a key that works, and Go's usage (null while unknown). */
export type GoReport = { key: GoKeyState; usage: GoUsage | null }

/** A project's usage limits, and what its runner last reported about the plans' usage (null while unknown). */
export function createAgentRepo(db: Kysely<DB>) {
  async function get(projectId: string): Promise<{ settings: UsageSettings; usage: Usage | null; go: GoReport | null }> {
    const row = await db.selectFrom('project_agent').selectAll().where('project_id', '=', projectId).executeTakeFirst()
    if (!row) return { settings: DEFAULT_USAGE_SETTINGS, usage: null, go: null }
    return {
      settings: { fiveHourMark: row.five_hour_mark, aheadOfPace: row.ahead_of_pace },
      usage: row.usage === null ? null : (JSON.parse(row.usage) as Usage),
      go: row.go === null ? null : (JSON.parse(row.go) as GoReport),
    }
  }

  async function write(projectId: string, set: { five_hour_mark?: number; ahead_of_pace?: number; usage?: string | null; go?: string }) {
    await db
      .insertInto('project_agent')
      .values({
        project_id: projectId,
        five_hour_mark: DEFAULT_USAGE_SETTINGS.fiveHourMark,
        ahead_of_pace: DEFAULT_USAGE_SETTINGS.aheadOfPace,
        usage: null,
        ...set,
      })
      .onConflict((oc) => oc.column('project_id').doUpdateSet(set))
      .execute()
  }

  return {
    get,
    async setSettings(projectId: string, settings: Partial<UsageSettings>): Promise<void> {
      const { fiveHourMark, aheadOfPace } = settings
      if (fiveHourMark === undefined && aheadOfPace === undefined) return
      await write(projectId, {
        ...(fiveHourMark === undefined ? {} : { five_hour_mark: fiveHourMark }),
        ...(aheadOfPace === undefined ? {} : { ahead_of_pace: aheadOfPace }),
      })
    },
    setUsage: (projectId: string, usage: Usage | null) => write(projectId, { usage: usage && JSON.stringify(usage) }),
    setGo: (projectId: string, go: GoReport) => write(projectId, { go: JSON.stringify(go) }),
    /** Whether an admin continued the request with Claude. */
    async onClaude(itemId: string): Promise<boolean> {
      const row = await db.selectFrom('feedback_items').select('claude_at').where('id', '=', itemId).executeTakeFirst()
      return row?.claude_at != null
    },
    /** Once set it stays. Says nothing about activity: no activity clock is touched. */
    async continueWithClaude(itemId: string, at: number): Promise<void> {
      await db.updateTable('feedback_items').set({ claude_at: at }).where('id', '=', itemId).where('claude_at', 'is', null).execute()
    },
    /** The unfinished requests of a project that continue with Claude. */
    async claudeItems(projectId: string): Promise<string[]> {
      const rows = await db
        .selectFrom('feedback_items')
        .select('id')
        .where('project_id', '=', projectId)
        .where('claude_at', 'is not', null)
        .where('status', 'not in', ['done', 'dismissed'])
        .orderBy('claude_at')
        .orderBy('id')
        .execute()
      return rows.map((r) => r.id)
    },
  }
}
