import { ACTIVITY_STALE_MS } from '@nooted/shared/activity'
import type { ActivityState } from '@nooted/shared/activity'
import type { Kysely } from 'kysely'
import type { DB } from '../db/schema.ts'

type ActivityRow = { item_id: string; state: string; detail: string | null; since: number; heartbeat_at: number }

export type ActivityView = { state: string; detail: string | null; since: number; heartbeatAt: number; stale: boolean }

/** Pure: the console's view of a row at time `now`. */
export function toView(row: ActivityRow, now: number): ActivityView {
  return {
    state: row.state,
    detail: row.detail,
    since: row.since,
    heartbeatAt: row.heartbeat_at,
    stale: now - row.heartbeat_at > ACTIVITY_STALE_MS,
  }
}

/**
 * What the runner is doing for an item. Lives in its own table: nothing here may touch feedback_items,
 * so reporting never counts as activity on the request. `now` is injectable so tests can pin the clock.
 */
export function createActivityRepo(db: Kysely<DB>, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now

  return {
    /**
     * Records the item's current activity. The same state keeps `since` and refreshes the heartbeat; a different
     * state restarts it. Returns false when the item is not in the project.
     */
    async report(projectId: string, itemId: string, state: ActivityState, detail?: string | null): Promise<boolean> {
      return db.transaction().execute(async (trx) => {
        const item = await trx.selectFrom('feedback_items').select('id').where('project_id', '=', projectId).where('id', '=', itemId).executeTakeFirst()
        if (!item) return false
        const t = now()
        const current = await trx.selectFrom('agent_activity').select('state').where('item_id', '=', itemId).executeTakeFirst()
        if (current && current.state === state) {
          await trx.updateTable('agent_activity').set({ detail: detail ?? null, heartbeat_at: t }).where('item_id', '=', itemId).execute()
        } else {
          await trx
            .insertInto('agent_activity')
            .values({ item_id: itemId, state, detail: detail ?? null, since: t, heartbeat_at: t })
            .onConflict((oc) => oc.column('item_id').doUpdateSet({ state, detail: detail ?? null, since: t, heartbeat_at: t }))
            .execute()
        }
        return true
      })
    },

    /** Removes the activity. Returns false when the item is not in the project. */
    async clear(projectId: string, itemId: string): Promise<boolean> {
      const item = await db.selectFrom('feedback_items').select('id').where('project_id', '=', projectId).where('id', '=', itemId).executeTakeFirst()
      if (!item) return false
      await db.deleteFrom('agent_activity').where('item_id', '=', itemId).execute()
      return true
    },

    async get(itemId: string): Promise<ActivityRow | null> {
      return (await db.selectFrom('agent_activity').selectAll().where('item_id', '=', itemId).executeTakeFirst()) ?? null
    },

    /** One query for many items. */
    async forItems(itemIds: string[]): Promise<Map<string, ActivityRow>> {
      const out = new Map<string, ActivityRow>()
      if (itemIds.length === 0) return out
      // Chunked to stay under SQLite's bound-parameter limit.
      for (let i = 0; i < itemIds.length; i += 500) {
        const rows = await db.selectFrom('agent_activity').selectAll().where('item_id', 'in', itemIds.slice(i, i + 500)).execute()
        for (const r of rows) out.set(r.item_id, r)
      }
      return out
    },
  }
}
