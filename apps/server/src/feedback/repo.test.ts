import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { createKysely, openDatabase } from '../db/node-sqlite-adapter.ts'
import { migrateToLatest } from '../db/migrate.ts'
import type { DB } from '../db/schema.ts'
import { createFeedbackRepo } from './repo.ts'

async function setup() {
  const db = createKysely<DB>(openDatabase(':memory:'))
  await migrateToLatest(db)
  let clock = 1000
  const tick = (to?: number) => (clock = to ?? clock + 1)
  const repo = createFeedbackRepo(db, { now: () => clock })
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
  const item = async (id: string) => (await repo.getForProject('p1', id))!
  return { db, repo, tick, addItem, item }
}

const user = { kind: 'user', userId: 'u1', label: 'A' } as const
const agent = { kind: 'agent', userId: 'u1', label: 'Claude' } as const

describe('feedback repo collaboration', () => {
  let t: Awaited<ReturnType<typeof setup>>
  beforeEach(async () => {
    t = await setup()
    await t.addItem('f1')
  })

  it('approves a new item, records who and when, and bumps updated_at', async () => {
    t.tick(2000)
    assert.equal(await t.repo.approve('p1', 'f1', 'u1'), 'ok')
    const i = await t.item('f1')
    assert.equal(i.status, 'approved')
    assert.equal(i.approvedBy, 'u1')
    assert.equal(i.approvedAt, 2000)
    assert.equal(i.updatedAt, 2000)
  })

  it('refuses to approve across projects, unknown items and finished items', async () => {
    assert.equal(await t.repo.approve('p2', 'f1', 'u1'), 'not_found')
    assert.equal(await t.repo.approve('p1', 'nope', 'u1'), 'not_found')
    await t.repo.setStatus('p1', 'f1', 'done')
    assert.equal(await t.repo.approve('p1', 'f1', 'u1'), 'invalid_status')
    assert.equal((await t.item('f1')).status, 'done')
  })

  it('an agent comment withdraws approval in the same step', async () => {
    await t.repo.approve('p1', 'f1', 'u1')
    t.tick(3000)
    const c = await t.repo.addComment('p1', 'f1', agent, 'changed it')
    assert.ok(c)
    const i = await t.item('f1')
    assert.equal(i.status, 'in_progress')
    assert.equal(i.approvedBy, null)
    assert.equal(i.approvedAt, null)
    assert.equal(i.updatedAt, 3000)
  })

  it('a human comment keeps approval but bumps updated_at', async () => {
    await t.repo.approve('p1', 'f1', 'u1')
    t.tick(3000)
    await t.repo.addComment('p1', 'f1', user, 'looks good')
    const i = await t.item('f1')
    assert.equal(i.status, 'approved')
    assert.equal(i.approvedBy, 'u1')
    assert.equal(i.updatedAt, 3000)
  })

  it('a preview change withdraws approval and bumps updated_at', async () => {
    await t.repo.approve('p1', 'f1', 'u1')
    t.tick(3000)
    assert.equal(await t.repo.setPreviewUrl('p1', 'f1', 'https://a.example.com'), true)
    const i = await t.item('f1')
    assert.equal(i.previewUrl, 'https://a.example.com')
    assert.equal(i.status, 'in_progress')
    assert.equal(i.approvedAt, null)
    assert.equal(i.updatedAt, 3000)
    assert.equal(await t.repo.setPreviewUrl('p1', 'f1', null), true)
    assert.equal((await t.item('f1')).previewUrl, null)
    assert.equal(await t.repo.setPreviewUrl('p2', 'f1', 'https://a.example.com'), false)
  })

  it('agent activity on an unapproved item does not change its status', async () => {
    await t.repo.addComment('p1', 'f1', agent, 'hi')
    assert.equal((await t.item('f1')).status, 'new')
  })

  it('comments are listed oldest first and are project-scoped', async () => {
    t.tick(2000)
    await t.repo.addComment('p1', 'f1', user, 'first')
    t.tick(2001)
    await t.repo.addComment('p1', 'f1', agent, 'second')
    assert.deepEqual((await t.repo.listComments('f1')).map((c) => c.body), ['first', 'second'])
    assert.equal(await t.repo.addComment('p2', 'f1', user, 'x'), null)
    assert.equal((await t.repo.listComments('f1')).length, 2)
  })

  it('links attachments to an agent comment and withdraws approval', async () => {
    await t.repo.approve('p1', 'f1', 'u1')
    const a = await t.repo.createAttachment({ itemId: 'f1', grantId: 'g1', blobKey: 'attachments/f1/a', contentType: 'image/png', size: 3 })
    assert.equal((await t.repo.listAttachments('f1')).length, 0)
    const c = await t.repo.addComment('p1', 'f1', { ...agent, grantId: 'g1' }, 'see [img1]', [a.id])
    assert.equal((await t.repo.getAttachment('f1', a.id))?.commentId, c?.id)
    assert.equal((await t.repo.listAttachments('f1')).length, 1)
    assert.equal((await t.item('f1')).status, 'in_progress')
  })

  it('rejects foreign, reused or user-supplied attachments without writing anything', async () => {
    const a = await t.repo.createAttachment({ itemId: 'f1', grantId: 'g1', blobKey: 'k', contentType: 'image/png', size: 3 })
    await assert.rejects(t.repo.addComment('p1', 'f1', { ...agent, grantId: 'g2' }, 'x', [a.id]))
    await assert.rejects(t.repo.addComment('p1', 'f1', user, 'x', [a.id]))
    assert.equal((await t.repo.listComments('f1')).length, 0)
    await t.repo.addComment('p1', 'f1', { ...agent, grantId: 'g1' }, 'ok', [a.id])
    await assert.rejects(t.repo.addComment('p1', 'f1', { ...agent, grantId: 'g1' }, 'again', [a.id]))
    assert.equal((await t.repo.listComments('f1')).length, 1)
  })

  it('markReferenced links only unreferenced attachments of the item', async () => {
    const a = await t.repo.createAttachment({ itemId: 'f1', grantId: 'g1', blobKey: 'k', contentType: 'image/png', size: 3 })
    const c = await t.repo.addComment('p1', 'f1', user, 'x')
    assert.equal(await t.repo.markReferenced('f1', c!.id, [a.id, 'nope']), 1)
    assert.equal(await t.repo.markReferenced('f1', c!.id, [a.id]), 0)
  })

  it('setStatus rejects approved and unknown values', async () => {
    await assert.rejects(t.repo.setStatus('p1', 'f1', 'approved'), /approving/)
    await assert.rejects(t.repo.setStatus('p1', 'f1', 'archived' as never))
    assert.equal((await t.item('f1')).status, 'new')
  })

  it('leaving approved through setStatus clears the approval and bumps updated_at', async () => {
    await t.repo.approve('p1', 'f1', 'u1')
    t.tick(4000)
    assert.equal(await t.repo.setStatus('p1', 'f1', 'in_progress'), true)
    const i = await t.item('f1')
    assert.equal(i.status, 'in_progress')
    assert.equal(i.approvedBy, null)
    assert.equal(i.approvedAt, null)
    assert.equal(i.updatedAt, 4000)
    assert.equal(await t.repo.setStatus('p2', 'f1', 'done'), false)
  })

  it('listChanges orders by (updated_at, id), pages without skipping ties, and honors since', async () => {
    await t.addItem('f0') // same clock (1000) as f1
    t.tick(1500)
    await t.addItem('f3')
    await t.addItem('f2')
    await t.addItem('other', 'p2')
    t.tick(2000)
    await t.repo.addComment('p1', 'f0', agent, 'bump') // f0 moves to 2000
    const all = await t.repo.listChanges('p1', { since: 0, limit: 50 })
    assert.deepEqual(all.entries.map((e) => e.id), ['f1', 'f2', 'f3', 'f0'])
    assert.equal(all.hasMore, false)
    assert.deepEqual(all.entries[3]?.latestComment, { authorKind: 'agent', createdAt: 2000 })
    assert.equal(all.entries[0]?.latestComment, null)

    const seen: string[] = []
    let after: { updatedAt: number; id: string } | undefined
    for (;;) {
      const page = await t.repo.listChanges('p1', { since: 0, limit: 1, after })
      seen.push(...page.entries.map((e) => e.id))
      if (!page.hasMore) break
      const last = page.entries[page.entries.length - 1]!
      after = { updatedAt: last.updatedAt, id: last.id }
    }
    assert.deepEqual(seen, ['f1', 'f2', 'f3', 'f0'])

    const later = await t.repo.listChanges('p1', { since: 1000, limit: 50 })
    assert.deepEqual(later.entries.map((e) => e.id), ['f2', 'f3', 'f0'])
    assert.equal(later.entries.every((e) => e.updatedAt > 1000), true)
  })
})
