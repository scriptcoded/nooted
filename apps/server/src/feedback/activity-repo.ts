import { ACTIVITY_STALE_MS } from '@nooted/shared/activity'
import type { ActivityState } from '@nooted/shared/activity'
import { LIMIT_REASONS } from '@nooted/shared/usage'
import type { Hold } from '@nooted/shared/usage'
import type { Kysely } from 'kysely'
import type { DB } from '../db/schema.ts'

type ActivityRow = {
  item_id: string
  state: string
  detail: string | null
  since: number
  heartbeat_at: number
  hold_reason: string | null
  hold_until: number | null
  run_anyway_at: number | null
}

export type ActivityView = {
  state: string
  detail: string | null
  since: number
  heartbeatAt: number
  stale: boolean
  /** The three below are only there while `held`. */
  holdReason?: string | null
  holdUntil?: number | null
  runAnyway?: boolean
}

/** Why and until when a held row waits, and whether an admin let it run; nothing for any other state. */
export function holdView(row: ActivityRow): Pick<ActivityView, 'holdReason' | 'holdUntil' | 'runAnyway'> {
  return row.state === 'held' ? { holdReason: row.hold_reason, holdUntil: row.hold_until, runAnyway: row.run_anyway_at !== null } : {}
}

/** Pure: the console's view of a row at time `now`. */
export function toView(row: ActivityRow, now: number): ActivityView {
  return {
    state: row.state,
    detail: row.detail,
    since: row.since,
    heartbeatAt: row.heartbeat_at,
    stale: now - row.heartbeat_at > ACTIVITY_STALE_MS,
    ...holdView(row),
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
     * state restarts it. Returns false when the item is not in the project. `hold` goes with the state `held`; a pass
     * to run anyway lasts while the item stays held, and any other state uses it up.
     */
    async report(projectId: string, itemId: string, state: ActivityState, detail?: string | null, hold?: Hold): Promise<boolean> {
      return db.transaction().execute(async (trx) => {
        const item = await trx.selectFrom('feedback_items').select('id').where('project_id', '=', projectId).where('id', '=', itemId).executeTakeFirst()
        if (!item) return false
        const t = now()
        const current = await trx.selectFrom('agent_activity').select('state').where('item_id', '=', itemId).executeTakeFirst()
        const held = { hold_reason: state === 'held' ? (hold?.reason ?? null) : null, hold_until: state === 'held' ? (hold?.until ?? null) : null }
        if (current && current.state === state) {
          // A pause takes back a pass given before it.
          const taken = hold?.reason === 'paused' ? { run_anyway_at: null } : {}
          await trx.updateTable('agent_activity').set({ detail: detail ?? null, heartbeat_at: t, ...held, ...taken }).where('item_id', '=', itemId).execute()
        } else {
          const next = { state, detail: detail ?? null, since: t, heartbeat_at: t, ...held, run_anyway_at: null }
          await trx
            .insertInto('agent_activity')
            .values({ item_id: itemId, ...next })
            .onConflict((oc) => oc.column('item_id').doUpdateSet(next))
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

    /** An admin's pass for the held step. False when the item isn't held by a limit, or its runner stopped reporting. */
    async runAnyway(itemId: string): Promise<boolean> {
      const t = now()
      const res = await db
        .updateTable('agent_activity')
        .set({ run_anyway_at: t })
        .where('item_id', '=', itemId)
        .where('state', '=', 'held')
        .where('hold_reason', 'in', [...LIMIT_REASONS])
        .where('heartbeat_at', '>=', t - ACTIVITY_STALE_MS)
        .executeTakeFirst()
      return res.numUpdatedRows > 0n
    },

    /** The items of a project with an unused pass. */
    async passes(projectId: string): Promise<string[]> {
      const rows = await db
        .selectFrom('agent_activity')
        .innerJoin('feedback_items', 'feedback_items.id', 'agent_activity.item_id')
        .select('agent_activity.item_id')
        .where('feedback_items.project_id', '=', projectId)
        .where('agent_activity.state', '=', 'held')
        .where('agent_activity.run_anyway_at', 'is not', null)
        .execute()
      return rows.map((r) => r.item_id)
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
