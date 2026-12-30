import { DEFAULT_USAGE_SETTINGS } from '@nooted/shared/usage'
import type { Usage, UsageSettings } from '@nooted/shared/usage'
import type { Kysely } from 'kysely'
import type { DB } from '../db/schema.ts'

/** A project's usage limits, and the plan's usage as its runner last reported it (null while unknown). */
export function createAgentRepo(db: Kysely<DB>) {
  async function get(projectId: string): Promise<{ settings: UsageSettings; usage: Usage | null }> {
    const row = await db.selectFrom('project_agent').selectAll().where('project_id', '=', projectId).executeTakeFirst()
    if (!row) return { settings: DEFAULT_USAGE_SETTINGS, usage: null }
    return {
      settings: { fiveHourMark: row.five_hour_mark, aheadOfPace: row.ahead_of_pace },
      usage: row.usage === null ? null : (JSON.parse(row.usage) as Usage),
    }
  }

  async function write(projectId: string, set: { five_hour_mark?: number; ahead_of_pace?: number; usage?: string | null }) {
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
  }
}
