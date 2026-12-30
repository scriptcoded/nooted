import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { migrateToLatest } from '../db/migrate.ts'
import { createKysely, openDatabase } from '../db/node-sqlite-adapter.ts'
import type { DB } from '../db/schema.ts'
import { createDeploymentRepo, MAX_WATCHED, WATCHED_AFTER_PRODUCTION_MS } from './deployment-repo.ts'
import { createFeedbackRepo } from './repo.ts'

const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const agent = { kind: 'agent' as const, label: 'Runner' }
const person = { kind: 'user' as const, label: 'A' }

async function setup() {
  const db = createKysely<DB>(openDatabase(':memory:'))
  await migrateToLatest(db)
  let clock = 1_000_000
  const now = () => clock
  const advance = (ms: number) => void (clock += ms)
  const repo = createDeploymentRepo(db, { now })
  const feedback = createFeedbackRepo(db, { now })
  await db.insertInto('users').values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@example.com', email_verified: 1, name: 'A', created_at: 1 }).execute()
  for (const p of ['p1', 'p2']) {
    await db.insertInto('projects').values({ id: p, name: p, public_key: `pk_${p}`, retention_days: 90, created_at: 1 }).execute()
  }
  const addItem = async (id: string, status = 'done', projectId = 'p1') => {
    await db
      .insertInto('feedback_items')
      .values({ id, project_id: projectId, client_report_id: `c-${id}`, reporter_id: 'u1', note: 'n', url: 'https://x', captured_at: 1, release: null, blob_key: `k-${id}`, created_at: clock, updated_at: clock, status })
      .execute()
  }
  const record = (id: string) => db.selectFrom('deployments').selectAll().where('item_id', '=', id).executeTakeFirst()
  const item = async (id: string) => ({ ...(await db.selectFrom('feedback_items').selectAll().where('id', '=', id).executeTakeFirstOrThrow()) })
  const watched = async (projectId = 'p1') => (await repo.listWatched(projectId)).map((w) => w.itemId)
  return { db, repo, feedback, addItem, record, item, watched, advance, now }
}

describe('deployment repo', () => {
  let t: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    t = await setup()
    await t.addItem('f1')
  })

  it('keeps the merge commit without touching the request', async () => {
    const before = await t.item('f1')
    t.advance(1000)
    await t.repo.recordMerge('f1', A)
    assert.equal((await t.record('f1'))!.merge_commit, A)
    await t.repo.set('f1', { release: 'github_release', devLive: true, productionLive: true })
    assert.deepEqual(await t.item('f1'), before)
  })

  it('changes nothing for the same commit, and starts over for another', async () => {
    await t.repo.recordMerge('f1', A)
    await t.repo.set('f1', { release: 'github_release', devLive: true })
    const first = { ...(await t.record('f1'))! }
    t.advance(1000)
    await t.repo.recordMerge('f1', A)
    assert.deepEqual({ ...(await t.record('f1'))! }, first)
    await t.repo.recordMerge('f1', B)
    assert.deepEqual({ ...(await t.record('f1'))! }, {
      item_id: 'f1', merge_commit: B, merged_at: t.now(), release: null, dev_live: 0, dev_live_at: null, production_live: 0, production_live_at: null,
    })
  })

  it('removes the record when a Done request is reopened, and only then', async () => {
    await t.addItem('f2', 'approved')
    await t.repo.recordMerge('f1', A)
    await t.repo.recordMerge('f2', A)
    // Recorded while still approved: marking it Done keeps it.
    await t.feedback.setStatus('p1', 'f2', 'done', agent)
    assert.ok(await t.record('f2'))
    await t.feedback.setStatus('p1', 'f1', 'done', person)
    assert.ok(await t.record('f1'))
    await t.feedback.setStatus('p1', 'f1', 'in_progress', person)
    assert.equal(await t.record('f1'), undefined)
    assert.deepEqual([...(await t.repo.forItems(['f1'])).keys()], [])
  })

  it('has no deployment for a request marked Done by hand', async () => {
    assert.equal(await t.repo.set('f1', { release: 'push_to_main' }), 'no_record')
    assert.deepEqual([...(await t.repo.forItems(['f1'])).keys()], [])
  })

  it('refuses a report for a request that is not Done', async () => {
    await t.addItem('f2', 'approved')
    await t.repo.recordMerge('f2', A)
    assert.equal(await t.repo.set('f2', { release: 'push_to_main' }), 'not_done')
    assert.equal((await t.record('f2'))!.release, null)
  })

  it('shows a deployment only once the release model has been reported', async () => {
    await t.repo.recordMerge('f1', A)
    assert.equal((await t.repo.forItems(['f1'])).size, 0)
    await t.repo.set('f1', { release: 'push_to_main' })
    assert.deepEqual((await t.repo.forItems(['f1'])).get('f1'), { release: 'push_to_main', devLive: false, productionLive: false })
  })

  it('leaves a value that is left out as it was', async () => {
    await t.repo.recordMerge('f1', A)
    await t.repo.set('f1', { release: 'github_release', devLive: true })
    await t.repo.set('f1', { release: 'github_release', productionLive: true })
    assert.deepEqual((await t.repo.forItems(['f1'])).get('f1'), { release: 'github_release', devLive: true, productionLive: true })
  })

  it('counts the first sight on dev once, however the value flaps', async () => {
    await t.repo.recordMerge('f1', A)
    const set = (devLive: boolean) => t.repo.set('f1', { release: 'github_release', devLive })
    assert.deepEqual(await set(true), { firstDevLive: true, firstProductionLive: false })
    const at = (await t.record('f1'))!.dev_live_at
    t.advance(1000)
    assert.deepEqual(await set(false), { firstDevLive: false, firstProductionLive: false })
    assert.equal((await t.record('f1'))!.dev_live, 0)
    assert.deepEqual(await set(true), { firstDevLive: false, firstProductionLive: false })
    assert.equal((await t.record('f1'))!.dev_live_at, at)
  })

  it('counts only production when both are first seen at once, and production once', async () => {
    await t.repo.recordMerge('f1', A)
    const both = () => t.repo.set('f1', { release: 'github_release', devLive: true, productionLive: true })
    assert.deepEqual(await both(), { firstDevLive: false, firstProductionLive: true })
    const at = (await t.record('f1'))!.production_live_at
    t.advance(1000)
    await t.repo.set('f1', { release: 'github_release', productionLive: false })
    assert.equal((await t.record('f1'))!.production_live, 0)
    assert.deepEqual(await both(), { firstDevLive: false, firstProductionLive: false })
    assert.equal((await t.record('f1'))!.production_live_at, at)
  })

  it('watches until 7 days after the first sight in production', async () => {
    await t.addItem('open', 'approved')
    await t.addItem('other', 'done', 'p2')
    for (const id of ['f1', 'open', 'other']) await t.repo.recordMerge(id, A)
    assert.deepEqual(await t.watched(), ['f1'])
    assert.deepEqual(await t.watched('p2'), ['other'])
    await t.repo.set('f1', { release: 'push_to_main', productionLive: true })
    t.advance(WATCHED_AFTER_PRODUCTION_MS - 1)
    assert.deepEqual(await t.watched(), ['f1'])
    t.advance(1)
    assert.deepEqual(await t.watched(), [])
    // Rolled back (reported within the week in practice): listed until it is live again.
    await t.repo.set('f1', { release: 'push_to_main', productionLive: false })
    assert.deepEqual(await t.watched(), ['f1'])
  })

  it('lists what it knows, newest merge first, at most 200', async () => {
    for (let i = 0; i < MAX_WATCHED + 2; i++) {
      await t.addItem(`n${i}`)
      t.advance(1)
      await t.repo.recordMerge(`n${i}`, A)
    }
    const list = await t.repo.listWatched('p1')
    assert.equal(list.length, MAX_WATCHED)
    assert.deepEqual(list[0], { itemId: `n${MAX_WATCHED + 1}`, mergeCommit: A, release: null, devLive: false, productionLive: false })
    assert.equal(list.at(-1)!.itemId, 'n2')
  })
})
