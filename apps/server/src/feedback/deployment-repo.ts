import type { ReleaseModel } from '@nooted/shared/request-status'
import type { Kysely } from 'kysely'
import type { DB } from '../db/schema.ts'

/** How long after the first sight in production a request is still checked, so that a rollback shows. */
export const WATCHED_AFTER_PRODUCTION_MS = 7 * 24 * 3600_000
export const MAX_WATCHED = 200

/** What the console shows. */
export type Deployment = { release: ReleaseModel; devLive: boolean; productionLive: boolean }

export type WatchedDeployment = { itemId: string; mergeCommit: string; release: ReleaseModel | null; devLive: boolean; productionLive: boolean }

/** A value left out stays as it was. */
export type DeploymentReport = { release: ReleaseModel; devLive?: boolean | undefined; productionLive?: boolean | undefined }

/** Whether this report is the one on which the request went live. Each is true for at most one report of a merge. */
export type DeploymentEvents = { firstDevLive: boolean; firstProductionLive: boolean }

const watched = (r: { item_id: string; merge_commit: string; release: string | null; dev_live: number; production_live: number }): WatchedDeployment => ({
  itemId: r.item_id,
  mergeCommit: r.merge_commit,
  release: r.release as ReleaseModel | null,
  devLive: r.dev_live === 1,
  productionLive: r.production_live === 1,
})

/** Nothing here touches the request: no status, approval or activity time. `now` is injectable for tests. */
export function createDeploymentRepo(db: Kysely<DB>, opts: { now?: () => number } = {}) {
  const now = opts.now ?? Date.now

  return {
    /** The same commit again changes nothing; another one replaces the record and forgets what was seen. */
    async recordMerge(itemId: string, mergeCommit: string): Promise<void> {
      const fresh = { merge_commit: mergeCommit, merged_at: now(), release: null, dev_live: 0, dev_live_at: null, production_live: 0, production_live_at: null }
      await db
        .insertInto('deployments')
        .values({ item_id: itemId, ...fresh })
        .onConflict((oc) => oc.column('item_id').doUpdateSet(fresh).where('deployments.merge_commit', '!=', mergeCommit))
        .execute()
    },

    async set(itemId: string, report: DeploymentReport): Promise<DeploymentEvents | 'no_record' | 'not_done'> {
      return db.transaction().execute(async (trx) => {
        const r = await trx
          .selectFrom('deployments')
          .innerJoin('feedback_items', 'feedback_items.id', 'deployments.item_id')
          .select(['feedback_items.status', 'deployments.dev_live', 'deployments.dev_live_at', 'deployments.production_live', 'deployments.production_live_at'])
          .where('deployments.item_id', '=', itemId)
          .executeTakeFirst()
        if (!r) return 'no_record'
        if (r.status !== 'done') return 'not_done'
        const t = now()
        const devLive = report.devLive ?? r.dev_live === 1
        const productionLive = report.productionLive ?? r.production_live === 1
        const devFirst = devLive && r.dev_live_at === null
        const productionFirst = productionLive && r.production_live_at === null
        await trx
          .updateTable('deployments')
          .set({
            release: report.release,
            dev_live: devLive ? 1 : 0,
            production_live: productionLive ? 1 : 0,
            ...(devFirst ? { dev_live_at: t } : {}),
            ...(productionFirst ? { production_live_at: t } : {}),
          })
          .where('item_id', '=', itemId)
          .execute()
        // Reaching dev is no news for a change that is already in production.
        return { firstDevLive: devFirst && !productionLive, firstProductionLive: productionFirst }
      })
    },

    /** The project's Done requests still worth checking, newest merge first. */
    async listWatched(projectId: string): Promise<WatchedDeployment[]> {
      const rows = await db
        .selectFrom('deployments')
        .innerJoin('feedback_items', 'feedback_items.id', 'deployments.item_id')
        .select(['deployments.item_id', 'deployments.merge_commit', 'deployments.release', 'deployments.dev_live', 'deployments.production_live'])
        .where('feedback_items.project_id', '=', projectId)
        .where('feedback_items.status', '=', 'done')
        .where((eb) => eb.or([eb('deployments.production_live', '=', 0), eb('deployments.production_live_at', '>', now() - WATCHED_AFTER_PRODUCTION_MS)]))
        .orderBy('deployments.merged_at', 'desc')
        .orderBy('deployments.item_id')
        .limit(MAX_WATCHED)
        .execute()
      return rows.map(watched)
    },

    /** What to show, by item id: only Done requests whose release model has been reported. */
    async forItems(itemIds: string[]): Promise<Map<string, Deployment>> {
      if (itemIds.length === 0) return new Map()
      const rows = await db
        .selectFrom('deployments')
        .innerJoin('feedback_items', 'feedback_items.id', 'deployments.item_id')
        .select(['deployments.item_id', 'deployments.release', 'deployments.dev_live', 'deployments.production_live'])
        .where('deployments.item_id', 'in', itemIds)
        .where('deployments.release', 'is not', null)
        .where('feedback_items.status', '=', 'done')
        .execute()
      return new Map(rows.map((r) => [r.item_id, { release: r.release as ReleaseModel, devLive: r.dev_live === 1, productionLive: r.production_live === 1 }]))
    },
  }
}
