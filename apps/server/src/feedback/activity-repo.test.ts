import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { ACTIVITY_STALE_MS } from '@nooted/shared/activity'
import { migrateToLatest } from '../db/migrate.ts'
import { createKysely, openDatabase } from '../db/node-sqlite-adapter.ts'
import type { DB } from '../db/schema.ts'
import { createActivityRepo, toView } from './activity-repo.ts'
import { createFeedbackRepo } from './repo.ts'

let n = 3000
const clockPlus = () => (n += 7000)

async function setup() {
  const db = createKysely<DB>(openDatabase(':memory:'))
  await migrateToLatest(db)
  let clock = 1000
  const tick = (to?: number) => (clock = to ?? clock + 1)
  const repo = createActivityRepo(db, { now: () => clock })
  const feedback = createFeedbackRepo(db, { now: () => clock })
  await db
    .insertInto('users')
    .values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@example.com', email_verified: 1, name: 'A', created_at: 1 })
    .execute()
  for (const p of ['p1', 'p2']) {
    await db.insertInto('projects').values({ id: p, name: p, public_key: `pk_${p}`, retention_days: 90, created_at: 1 }).execute()
  }
  const addItem = (id: string, projectId = 'p1') =>
    db
      .insertInto('feedback_items')
      .values({
        id, project_id: projectId, client_report_id: `c-${id}`, reporter_id: 'u1', note: 'n', url: 'https://x',
        captured_at: 1, release: null, blob_key: `k-${id}`, created_at: clock, updated_at: clock,
      })
      .execute()
  return { db, repo, feedback, tick, addItem }
}

describe('activity repo', () => {
  let t: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    t = await setup()
    await t.addItem('f1')
  })

  it('sets an activity beginning now', async () => {
    t.tick(2000)
    assert.equal(await t.repo.report('p1', 'f1', 'implementing', 'Making the change'), true)
    assert.deepEqual({ ...(await t.repo.get('f1')) }, { item_id: 'f1', state: 'implementing', detail: 'Making the change', since: 2000, heartbeat_at: 2000, hold_reason: null, hold_until: null, run_anyway_at: null })
  })

  it('records a hold, keeps a pass while held and drops it with any other state', async () => {
    t.tick(2000)
    await t.repo.report('p1', 'f1', 'held', 'd', { reason: 'weekly', until: 9000 })
    assert.equal(await t.repo.runAnyway('f1'), true)
    t.tick(3000)
    await t.repo.report('p1', 'f1', 'held', 'd', { reason: 'five_hour', until: 8000 })
    const row = (await t.repo.get('f1'))!
    assert.deepEqual([row.hold_reason, row.hold_until, row.run_anyway_at], ['five_hour', 8000, 2000])
    assert.deepEqual(await t.repo.passes('p1'), ['f1'])
    assert.deepEqual(await t.repo.passes('p2'), [])
    assert.deepEqual(toView(row, 3000), { state: 'held', detail: 'd', since: 2000, heartbeatAt: 3000, stale: false, holdReason: 'five_hour', holdUntil: 8000, runAnyway: true })
    await t.repo.report('p1', 'f1', 'thinking')
    const after = (await t.repo.get('f1'))!
    assert.deepEqual([after.hold_reason, after.hold_until, after.run_anyway_at], [null, null, null])
    assert.equal(await t.repo.runAnyway('f1'), false)
    await t.repo.report('p1', 'f1', 'held', 'd', { reason: 'weekly', until: 9000 })
    assert.equal((await t.repo.get('f1'))!.run_anyway_at, null)
  })

  it('refuses a pass when the runner stopped reporting', async () => {
    t.tick(2000)
    await t.repo.report('p1', 'f1', 'held', 'd', { reason: 'weekly', until: 9000 })
    t.tick(2000 + ACTIVITY_STALE_MS + 1)
    assert.equal(await t.repo.runAnyway('f1'), false)
    // A clock that stepped back a little does not make it stale.
    t.tick(1500)
    assert.equal(await t.repo.runAnyway('f1'), true)
  })

  it('keeps since on the same state, refreshing heartbeat and detail', async () => {
    t.tick(2000)
    await t.repo.report('p1', 'f1', 'thinking', 'a')
    t.tick(22_000)
    await t.repo.report('p1', 'f1', 'thinking', 'b')
    const row = (await t.repo.get('f1'))!
    assert.equal(row.since, 2000)
    assert.equal(row.heartbeat_at, 22_000)
    assert.equal(row.detail, 'b')
    t.tick(23_000)
    await t.repo.report('p1', 'f1', 'thinking')
    assert.equal((await t.repo.get('f1'))!.detail, null)
  })

  it('restarts since on a different state', async () => {
    t.tick(2000)
    await t.repo.report('p1', 'f1', 'thinking')
    t.tick(5000)
    await t.repo.report('p1', 'f1', 'implementing')
    const row = (await t.repo.get('f1'))!
    assert.equal(row.state, 'implementing')
    assert.equal(row.since, 5000)
    assert.equal(row.heartbeat_at, 5000)
  })

  it('clears, and clearing nothing is fine', async () => {
    await t.repo.report('p1', 'f1', 'testing')
    assert.equal(await t.repo.clear('p1', 'f1'), true)
    assert.equal(await t.repo.get('f1'), null)
    assert.equal(await t.repo.clear('p1', 'f1'), true)
  })

  it('is scoped to the project', async () => {
    assert.equal(await t.repo.report('p2', 'f1', 'thinking'), false)
    assert.equal(await t.repo.report('p1', 'nope', 'thinking'), false)
    assert.equal(await t.repo.get('f1'), null)
    await t.repo.report('p1', 'f1', 'thinking')
    assert.equal(await t.repo.clear('p2', 'f1'), false)
    assert.ok(await t.repo.get('f1'))
  })

  it('is removed with its item', async () => {
    await t.repo.report('p1', 'f1', 'thinking')
    await t.db.deleteFrom('feedback_items').where('id', '=', 'f1').execute()
    assert.equal(await t.repo.get('f1'), null)
  })

  it('forItems returns rows for the given ids only', async () => {
    await t.addItem('f2')
    await t.addItem('f3')
    await t.repo.report('p1', 'f1', 'thinking')
    await t.repo.report('p1', 'f2', 'waiting')
    const m = await t.repo.forItems(['f1', 'f2', 'f3', 'zz'])
    assert.deepEqual([...m.keys()].sort(), ['f1', 'f2'])
    assert.equal((await t.repo.forItems([])).size, 0)
  })

  it('marks stale strictly after the threshold', () => {
    const row = { item_id: 'f1', state: 'implementing', detail: null, since: 0, heartbeat_at: 10_000, hold_reason: null, hold_until: null, run_anyway_at: null }
    assert.equal(toView(row, 10_000 + ACTIVITY_STALE_MS).stale, false)
    assert.equal(toView(row, 10_000 + ACTIVITY_STALE_MS + 1).stale, true)
    assert.deepEqual(toView(row, 10_000), { state: 'implementing', detail: null, since: 0, heartbeatAt: 10_000, stale: false })
  })

  it('never touches the request: updated_at, approval and the change feed stay put', async () => {
    t.tick(2000)
    assert.equal(await t.feedback.approve('p1', 'f1', 'u1'), 'ok')
    const before = await t.db.selectFrom('feedback_items').selectAll().where('id', '=', 'f1').executeTakeFirstOrThrow()
    const feedBefore = await t.feedback.listChanges('p1', { since: 2000, limit: 50 })
    assert.equal(feedBefore.entries.length, 0)
    for (const state of ['waiting', 'releasing', 'testing', 'waiting'] as const) {
      t.tick(clockPlus())
      await t.repo.report('p1', 'f1', state, 'x')
      await t.repo.report('p1', 'f1', state, 'y')
    }
    await t.repo.clear('p1', 'f1')
    const after = await t.db.selectFrom('feedback_items').selectAll().where('id', '=', 'f1').executeTakeFirstOrThrow()
    assert.deepEqual({ ...after }, { ...before })
    assert.equal(after.status, 'approved')
    assert.equal(after.approved_by, 'u1')
    assert.equal((await t.feedback.listChanges('p1', { since: 2000, limit: 50 })).entries.length, 0)
    assert.equal((await t.db.selectFrom('feedback_comments').selectAll().execute()).length, 0)
  })
})
