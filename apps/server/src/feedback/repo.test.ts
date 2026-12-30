import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, it } from 'node:test'
import { gzipSync } from 'node:zlib'
import { sql } from 'kysely'
import type { ReportPayload } from '@nooted/shared'
import { createFsBlobStore } from '../blobs.ts'
import { createKysely, openDatabase } from '../db/node-sqlite-adapter.ts'
import { migrateToLatest } from '../db/migrate.ts'
import type { DB } from '../db/schema.ts'
import { AttachmentError, createFeedbackRepo, userGrant } from './repo.ts'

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
    await t.repo.setStatus('p1', 'f1', 'done', { kind: 'user', label: 'Uma' })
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
    assert.equal(await t.repo.setPreviewUrl('p1', 'f1', 'https://a.example.com', null, { kind: 'agent', label: 'Claude' }), true)
    const i = await t.item('f1')
    assert.equal(i.previewUrl, 'https://a.example.com')
    assert.equal(i.status, 'in_progress')
    assert.equal(i.approvedAt, null)
    assert.equal(i.updatedAt, 3000)
    assert.equal(await t.repo.setPreviewUrl('p1', 'f1', null, null, { kind: 'agent', label: 'Claude' }), true)
    assert.equal((await t.item('f1')).previewUrl, null)
    assert.equal(await t.repo.setPreviewUrl('p2', 'f1', 'https://a.example.com', null, { kind: 'agent', label: 'Claude' }), false)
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

  it('keeps an agent’s reply fields, and refuses them from a person', async () => {
    t.tick(2000)
    const fields = { title: 'Move the deck', question: 'Which?', options: [{ label: 'Zebra', note: 'why', recommended: true }, { label: 'Apple' }], summary: 'Moves it.', agent: 'Claude Code', model: 'opus' }
    const asked = await t.repo.addComment('p1', 'f1', agent, 'Reply', [], fields)
    const { title, ...stored } = fields
    assert.partialDeepStrictEqual(await t.repo.getComment('f1', asked!.id), stored)
    assert.equal((await t.repo.getForProject('p1', 'f1'))!.title, title)
    await assert.rejects(t.repo.addComment('p1', 'f1', user, 'x', [], { title: 'Mine' }), /Only agent/)
    t.tick(2001)
    await t.repo.addComment('p1', 'f1', user, 'Apple')
    await t.repo.addComment('p1', 'f1', agent, 'Done.')
    assert.deepEqual((await t.repo.listComments('f1')).map((c) => c.question), ['Which?', null, null])
    // A comment without a title keeps the request's.
    assert.equal((await t.repo.getForProject('p1', 'f1'))!.title, title)
  })

  it('reads the answers of an older comment as options', async () => {
    const c = await t.repo.addComment('p1', 'f1', agent, 'Which?')
    await t.db.updateTable('feedback_comments').set({ answers: '["A","B"]' }).where('id', '=', c!.id).execute()
    assert.deepEqual((await t.repo.getComment('f1', c!.id))!.options, [{ label: 'A' }, { label: 'B' }])
  })

  it('lets a person attach their own uploads only, and never an agent’s to them', async () => {
    const mine = await t.repo.createAttachment({ itemId: 'f1', grantId: userGrant('u1'), blobKey: 'k1', contentType: 'image/png', size: 3 })
    const agents = await t.repo.createAttachment({ itemId: 'f1', grantId: 'g1', blobKey: 'k2', contentType: 'image/png', size: 3 })
    await assert.rejects(t.repo.addComment('p1', 'f1', { ...user, userId: 'u2' }, 'x', [mine.id]), AttachmentError)
    await assert.rejects(t.repo.addComment('p1', 'f1', user, 'x', [agents.id]), AttachmentError)
    await assert.rejects(t.repo.addComment('p1', 'f1', { ...agent, grantId: 'g1' }, 'x', [mine.id]), AttachmentError)
    await assert.rejects(t.repo.addComment('p1', 'f1', agent, 'x', [mine.id]), AttachmentError)
    assert.equal((await t.repo.listComments('f1')).length, 0)
    const c = await t.repo.addComment('p1', 'f1', user, 'see [img1]', [mine.id])
    assert.equal((await t.repo.getAttachment('f1', mine.id))?.commentId, c?.id)
  })

  it('markReferenced links only unreferenced attachments of the item', async () => {
    const a = await t.repo.createAttachment({ itemId: 'f1', grantId: 'g1', blobKey: 'k', contentType: 'image/png', size: 3 })
    const c = await t.repo.addComment('p1', 'f1', user, 'x')
    assert.equal(await t.repo.markReferenced('f1', c!.id, [a.id, 'nope']), 1)
    assert.equal(await t.repo.markReferenced('f1', c!.id, [a.id]), 0)
  })

  it('setStatus rejects approved and unknown values', async () => {
    await assert.rejects(t.repo.setStatus('p1', 'f1', 'approved', { kind: 'user', label: 'Uma' }), /approving/)
    await assert.rejects(t.repo.setStatus('p1', 'f1', 'archived' as never, { kind: 'user', label: 'Uma' }))
    assert.equal((await t.item('f1')).status, 'new')
  })

  it('leaving approved through setStatus clears the approval and bumps updated_at', async () => {
    await t.repo.approve('p1', 'f1', 'u1')
    t.tick(4000)
    assert.equal(await t.repo.setStatus('p1', 'f1', 'in_progress', { kind: 'user', label: 'Uma' }), true)
    const i = await t.item('f1')
    assert.equal(i.status, 'in_progress')
    assert.equal(i.approvedBy, null)
    assert.equal(i.approvedAt, null)
    assert.equal(i.updatedAt, 4000)
    assert.equal(await t.repo.setStatus('p2', 'f1', 'done', { kind: 'user', label: 'Uma' }), false)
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

const capture = (n: number) => ({
  n,
  url: 'https://shop.example.com/cart',
  capturedAt: 1_700_000_000_000,
  viewport: { width: 800, height: 600 },
  scroll: { x: 0, y: 0 },
  demo: false,
  events: [
    { type: 4, timestamp: 1, data: {} },
    { type: 2, timestamp: 2, data: {} },
  ],
  marks: [],
})

function report(clientReportId: string, note = 'Follow-up [1]', captures = 1) {
  const payload = {
    clientReportId,
    note,
    url: 'https://shop.example.com/pay',
    capturedAt: 1_700_000_001_000,
    release: 'v9',
    device: { userAgent: 'test', viewport: { width: 800, height: 600, devicePixelRatio: 2 } },
    captures: Array.from({ length: captures }, (_, i) => capture(i + 1)),
  } as ReportPayload
  return { payload, compressed: gzipSync(Buffer.from(JSON.stringify(payload))) }
}

describe('report comments', () => {
  let t: Awaited<ReturnType<typeof setup>>
  let blobs: ReturnType<typeof createFsBlobStore>
  const reporter = { id: 'u1', name: 'Ada' }
  const origin = (id: string, createdAt: number, projectId = 'p1') =>
    t.db
      .insertInto('feedback_comments')
      .values({
        id, item_id: id, kind: 'report', author_kind: 'user', author_user_id: 'u1', author_label: 'A', body: 'n',
        report_blob_key: `k-${id}`, capture_count: 2, page_url: 'https://x', captured_at: 1, client_report_id: `c-${id}`, created_at: createdAt,
      })
      .execute()
  beforeEach(async () => {
    t = await setup()
    blobs = createFsBlobStore(await mkdtemp(join(tmpdir(), 'nooted-repo-blobs-')))
    await t.addItem('f1')
    await origin('f1', 1000)
  })

  it('stores a follow-up report under its own id, numbering captures per comment', async () => {
    t.tick(2000)
    const r = report('cr-1', 'See [1]')
    const c = await t.repo.addReportComment('p1', 'f1', reporter, r, { blobs })
    assert.ok(c)
    assert.notEqual(c.id, 'f1')
    assert.equal(c.itemId, 'f1')
    assert.equal(c.kind, 'report')
    assert.equal(c.authorKind, 'user')
    assert.equal(c.authorUserId, 'u1')
    assert.equal(c.authorLabel, 'Ada')
    assert.equal(c.body, 'See [1]')
    assert.equal(c.pageUrl, 'https://shop.example.com/pay')
    assert.equal(c.capturedAt, 1_700_000_001_000)
    assert.equal(c.release, 'v9')
    assert.equal(c.captureCount, 1)
    assert.equal(c.clientReportId, 'cr-1')
    assert.equal(c.createdAt, 2000)
    assert.ok(!('reportBlobKey' in c))
    const stored = await blobs.get(`projects/p1/reports/${c.id}.json.gz`)
    assert.ok(stored && Buffer.compare(Buffer.from(stored), Buffer.from(r.compressed)) === 0)

    // The original (2 captures) and the follow-up (capture 1) are separate comments with separate counts.
    const listed = await t.repo.listComments('f1')
    assert.deepEqual(listed.map((x) => [x.id, x.kind, x.captureCount]), [['f1', 'report', 2], [c.id, 'report', 1]])
    const records = await t.repo.listReportComments('f1')
    assert.deepEqual(records.map((x) => x.reportBlobKey), ['k-f1', `projects/p1/reports/${c.id}.json.gz`])
    assert.equal((await t.repo.getOriginalReport('f1'))?.id, 'f1')
    assert.equal((await t.repo.getReportComment('f1', c.id))?.captureCount, 1)
    assert.deepEqual(await t.repo.getComment('f1', c.id), c)
    assert.equal(await t.repo.getComment('f1', 'nope'), null)
  })

  it('bumps updated_at and keeps an approval in place', async () => {
    t.tick(1500)
    assert.equal(await t.repo.approve('p1', 'f1', 'u1'), 'ok')
    t.tick(3000)
    await t.repo.addReportComment('p1', 'f1', reporter, report('cr-1'), { blobs })
    const i = await t.item('f1')
    assert.equal(i.status, 'approved')
    assert.equal(i.approvedBy, 'u1')
    assert.equal(i.approvedAt, 1500)
    assert.equal(i.updatedAt, 3000)
  })

  it('is idempotent by client report id and stores no second blob', async () => {
    const first = await t.repo.addReportComment('p1', 'f1', reporter, report('cr-1'), { blobs })
    const puts: string[] = []
    const put = blobs.put
    blobs.put = (k, b) => (puts.push(k), put(k, b))
    t.tick(5000)
    const again = await t.repo.addReportComment('p1', 'f1', reporter, report('cr-1'), { blobs })
    assert.deepEqual(again, first)
    assert.deepEqual(puts, [])
    assert.equal((await t.repo.listReportComments('f1')).length, 2)
    assert.equal((await t.item('f1')).updatedAt, 1000) // the retry did not bump again
  })

  it('returns null for an item of another project and stores nothing', async () => {
    const puts: string[] = []
    const put = blobs.put
    blobs.put = (k, b) => (puts.push(k), put(k, b))
    assert.equal(await t.repo.addReportComment('p2', 'f1', reporter, report('cr-1'), { blobs }), null)
    assert.equal(await t.repo.addReportComment('p1', 'nope', reporter, report('cr-1'), { blobs }), null)
    assert.deepEqual(puts, [])
    assert.equal((await t.repo.listComments('f1')).length, 1)
  })

  it('removes the blob when the insert fails', async () => {
    const deleted: string[] = []
    const del = blobs.delete
    blobs.delete = (k) => (deleted.push(k), del(k))
    await sql`CREATE TRIGGER boom BEFORE INSERT ON feedback_comments BEGIN SELECT RAISE(ABORT, 'boom'); END`.execute(t.db)
    await assert.rejects(t.repo.addReportComment('p1', 'f1', reporter, report('cr-1'), { blobs }), /boom/)
    assert.equal((await t.item('f1')).updatedAt, 1000) // the bump rolled back too
    assert.equal(deleted.length, 1)
    assert.equal(await blobs.get(deleted[0]!), null)
  })

  it('lists plain comments as plain, and the original first on equal timestamps', async () => {
    t.tick(1000)
    const plain = await t.repo.addComment('p1', 'f1', user, 'hello')
    assert.equal(plain?.kind, 'comment')
    assert.equal(plain?.captureCount, 0)
    assert.equal(plain?.pageUrl, null)
    assert.equal(plain?.clientReportId, null)
    assert.deepEqual((await t.repo.listComments('f1')).map((c) => c.id), ['f1', plain!.id])
    assert.deepEqual((await t.repo.listReportComments('f1')).map((c) => c.id), ['f1'])
    assert.equal(await t.repo.getReportComment('f1', plain!.id), null)
  })

  it('does not treat an item without a report comment as having an original', async () => {
    await t.addItem('bare')
    assert.equal(await t.repo.getOriginalReport('bare'), null)
  })
})

describe('status events', () => {
  it('records who changed the status, in order, and nothing when it stays the same', async () => {
    const t = await setup()
    await t.addItem('f1')
    const uma = { kind: 'user', label: 'Uma' } as const
    const claude = { kind: 'agent', label: 'Claude' } as const
    await t.repo.setStatus('p1', 'f1', 'in_progress', uma)
    await t.repo.setStatus('p1', 'f1', 'in_progress', uma)
    await t.repo.setPreviewUrl('p1', 'f1', 'https://a.example.com', 'ready', claude)
    assert.equal(await t.repo.approve('p1', 'f1', 'u1'), 'ok')
    await t.repo.addComment('p1', 'f1', { kind: 'agent', userId: 'u1', label: 'Claude' }, 'One more thing')
    await t.repo.addComment('p1', 'f1', { kind: 'agent', userId: 'u1', label: 'Claude' }, 'And another')
    await t.repo.setStatus('p1', 'f1', 'done', claude)
    const events = await t.repo.listStatusEvents('f1')
    assert.deepEqual(
      events.map((e) => [e.from, e.to, e.byKind, e.noPreview ?? false]),
      [
        ['new', 'in_progress', 'user', false],
        ['in_progress', 'approved', 'user', false],
        ['approved', 'in_progress', 'agent', false],
        ['in_progress', 'done', 'agent', false],
      ],
    )
    assert.equal(events[2]!.by, 'Claude')
  })

  it('an approval says when there was no working preview', async () => {
    for (const [url, status, expected] of [
      [null, null, true],
      ['https://a.example.com', 'unreachable', true],
      ['https://a.example.com', 'connecting', true],
      ['https://a.example.com', 'ready', false],
      ['https://a.example.com', null, false],
    ] as const) {
      const t = await setup()
    await t.addItem('f1')
      await t.repo.setPreviewUrl('p1', 'f1', url, status, { kind: 'agent', label: 'Claude' })
      await t.repo.approve('p1', 'f1', 'u1')
      assert.equal((await t.repo.listStatusEvents('f1')).at(-1)!.noPreview ?? false, expected, `${url} ${status}`)
    }
  })

  it('a refused approval or an unknown item records nothing', async () => {
    const t = await setup()
    await t.addItem('f1')
    assert.equal(await t.repo.approve('p2', 'f1', 'u1'), 'not_found')
    assert.equal(await t.repo.setStatus('p2', 'f1', 'done', { kind: 'user', label: 'Uma' }), false)
    assert.deepEqual(await t.repo.listStatusEvents('f1'), [])
  })
})
