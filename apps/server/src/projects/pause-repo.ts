import type { Kysely } from 'kysely'
import type { DB } from '../db/schema.ts'

export type Pause = { by: string; at: number }

/** The pause of all agent work, for the whole instance. */
export function createPauseRepo(db: Kysely<DB>) {
  return {
    async get(): Promise<Pause | null> {
      const row = await db.selectFrom('agent_pause').selectAll().executeTakeFirst()
      return row ? { by: row.paused_by, at: row.paused_at } : null
    },
    /** Pausing what is paused keeps who paused it first, and when. */
    async pause(by: string, at: number): Promise<void> {
      await db.insertInto('agent_pause').values({ id: 1, paused_by: by, paused_at: at }).onConflict((oc) => oc.doNothing()).execute()
    },
    async resume(): Promise<void> {
      await db.deleteFrom('agent_pause').execute()
    },
  }
}
