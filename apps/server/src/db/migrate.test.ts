import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { sql } from 'kysely'
import type { Kysely } from 'kysely'
import { Migrator } from 'kysely/migration'
import { migrateToLatest } from './migrate.ts'
import * as m001 from './migrations/001_init.ts'
import * as m002 from './migrations/002_capture_count.ts'
import * as m003 from './migrations/003_oauth.ts'
import * as m004 from './migrations/004_oauth_token_binding.ts'
import * as m005 from './migrations/005_collaboration.ts'
import * as m006 from './migrations/006_agent_activity.ts'
import { BACKFILL_REPORT_COMMENTS } from './migrations/007_report_comments.ts'
import { createFeedbackRepo } from '../feedback/repo.ts'
import { createKysely, openDatabase } from './node-sqlite-adapter.ts'
import type { DB } from './schema.ts'

describe('migrations', () => {
  let db: Kysely<DB>

  beforeEach(() => {
    db = createKysely<DB>(openDatabase(':memory:'))
  })

  afterEach(async () => {
    await db.destroy()
  })

  it('applies once and is a no-op the second time', async () => {
    await migrateToLatest(db)
    const executed = await db.selectFrom('kysely_migration' as never).selectAll().execute()
    assert.equal(executed.length, 16)
    await migrateToLatest(db)
    assert.equal((await db.selectFrom('kysely_migration' as never).selectAll().execute()).length, 16)
  })

  it('creates tables that match the DB types and cascades deletes', async () => {
    await migrateToLatest(db)
    const now = Date.now()
    await db
      .insertInto('users')
      .values({ id: 'u1', issuer: 'iss', subject: 'sub', email: 'a@example.com', email_verified: 1, name: 'A', created_at: now })
      .execute()
    await db.insertInto('sessions').values({ id_hash: 'h', user_id: 'u1', expires_at: now + 1, created_at: now }).execute()
    await db
      .insertInto('login_attempts')
      .values({ id: 'l1', state: 's', code_verifier: 'v', nonce: 'n', return_to: '/', expires_at: now + 1 })
      .execute()
    await db
      .insertInto('projects')
      .values({ id: 'p1', name: 'Shop', public_key: 'pk_1', retention_days: null, created_at: now })
      .execute()
    await db.insertInto('project_origins').values({ project_id: 'p1', origin: 'https://shop.example.com' }).execute()
    await db.insertInto('project_members').values({ project_id: 'p1', email_lower: 'a@example.com', user_id: 'u1' }).execute()
    await db
      .insertInto('upload_tokens')
      .values({ id: 't1', hash: 'th', user_id: 'u1', project_id: 'p1', expires_at: now + 1, revoked_at: null, created_at: now })
      .execute()
    await db
      .insertInto('feedback_items')
      .values({
        id: 'f1', project_id: 'p1', client_report_id: 'c1', reporter_id: 'u1', note: 'n', url: 'https://x',
        captured_at: now, release: null, blob_key: 'reports/f1.json.gz', created_at: now,
      })
      .execute()

    const item = await db.selectFrom('feedback_items').selectAll().executeTakeFirstOrThrow()
    assert.equal(item.status, 'new')
    assert.equal((await db.selectFrom('users').selectAll().execute()).length, 1)
    assert.equal((await db.selectFrom('sessions').selectAll().execute()).length, 1)
    assert.equal((await db.selectFrom('login_attempts').selectAll().execute()).length, 1)
    assert.equal((await db.selectFrom('upload_tokens').selectAll().execute()).length, 1)

    await assert.rejects(
      db
        .insertInto('feedback_items')
        .values({
          id: 'f2', project_id: 'p1', client_report_id: 'c1', reporter_id: 'u1', note: 'n', url: 'u',
          captured_at: now, release: null, blob_key: 'k', created_at: now,
        })
        .execute(),
      /UNIQUE/,
    )

    await db.deleteFrom('projects').where('id', '=', 'p1').execute()
    for (const table of ['project_origins', 'project_members', 'upload_tokens', 'feedback_items'] as const) {
      assert.equal((await db.selectFrom(table).selectAll().execute()).length, 0, table)
    }

    // deleting a user cascades sessions
    await db.deleteFrom('users').where('id', '=', 'u1').execute()
    assert.equal((await db.selectFrom('sessions').selectAll().execute()).length, 0)
  })

  it('sets project_members.user_id null when the user is deleted', async () => {
    await migrateToLatest(db)
    const now = Date.now()
    await db
      .insertInto('users')
      .values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@example.com', email_verified: 1, name: 'A', created_at: now })
      .execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'P', public_key: 'pk_1', retention_days: 90, created_at: now }).execute()
    await db.insertInto('project_members').values({ project_id: 'p1', email_lower: 'a@example.com', user_id: 'u1' }).execute()
    await db.deleteFrom('users').execute()
    const member = await db.selectFrom('project_members').selectAll().executeTakeFirstOrThrow()
    assert.equal(member.user_id, null)
  })

  it('adds capture_count with 0 for rows that existed before 002', async () => {
    const first = new Migrator({ db, provider: { getMigrations: async () => ({ '001_init': m001 }) } })
    const { error } = await first.migrateToLatest()
    assert.equal(error, undefined)
    const now = Date.now()
    await db
      .insertInto('users')
      .values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@example.com', email_verified: 1, name: 'A', created_at: now })
      .execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'P', public_key: 'pk_1', retention_days: 90, created_at: now }).execute()
    await db
      .insertInto('feedback_items')
      .values({
        id: 'f1', project_id: 'p1', client_report_id: 'c1', reporter_id: 'u1', note: 'n', url: 'https://x',
        captured_at: now, release: null, blob_key: 'k', created_at: now,
      })
      .execute()
    await migrateToLatest(db)
    assert.equal((await db.selectFrom('feedback_items').selectAll().executeTakeFirstOrThrow()).capture_count, 0)
  })

  it('003 creates the oauth tables and normalizes unknown statuses', async () => {
    const first = new Migrator({ db, provider: { getMigrations: async () => ({ '001_init': m001, '002_capture_count': m002 }) } })
    assert.equal((await first.migrateToLatest()).error, undefined)
    const now = Date.now()
    await db
      .insertInto('users')
      .values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@example.com', email_verified: 1, name: 'A', created_at: now })
      .execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'P', public_key: 'pk_1', retention_days: 90, created_at: now }).execute()
    const statuses = ['new', 'in_progress', 'done', 'dismissed', 'archived', 'Open', '']
    for (const [i, status] of statuses.entries()) {
      await db
        .insertInto('feedback_items')
        .values({
          id: `f${i}`, project_id: 'p1', client_report_id: `c${i}`, reporter_id: 'u1', note: 'n', url: 'https://x',
          captured_at: now, status, release: null, blob_key: 'k', created_at: now,
        })
        .execute()
    }
    await migrateToLatest(db)
    const rows = await db.selectFrom('feedback_items').select(['id', 'status']).orderBy('id').execute()
    assert.deepEqual(
      rows.map((r) => r.status),
      ['new', 'in_progress', 'done', 'dismissed', 'new', 'new', 'new'],
    )

    // Tables exist with usable columns and cascades.
    await db.insertInto('oauth_clients').values({ id: 'c1', name: 'Claude', redirect_uris: '["http://127.0.0.1/cb"]', created_at: now, last_used_at: null }).execute()
    await db
      .insertInto('oauth_requests')
      .values({
        id: 'r1', client_id: 'c1', user_id: 'u1', redirect_uri: 'http://127.0.0.1/cb', state: null, code_challenge: 'x',
        scopes: 'feedback.read', resource: 'http://x/mcp', expires_at: now + 1, used_at: null,
      })
      .execute()
    const grant = { id: 'g1', user_id: 'u1', client_id: 'c1', scopes: 'feedback.read', created_at: now, last_used_at: null, revoked_at: null }
    await db.insertInto('oauth_grants').values(grant).execute()
    await assert.rejects(db.insertInto('oauth_grants').values({ ...grant, id: 'g2' }).execute(), /UNIQUE/)
    await db.updateTable('oauth_grants').set({ revoked_at: now }).where('id', '=', 'g1').execute()
    await db.insertInto('oauth_grants').values({ ...grant, id: 'g2' }).execute()
    await db
      .insertInto('oauth_codes')
      .values({
        hash: 'h', grant_id: 'g2', request_id: 'r1', redirect_uri: 'http://127.0.0.1/cb', code_challenge: 'x',
        resource: 'http://x/mcp', scopes: 'feedback.read', expires_at: now + 1, used_at: null,
      })
      .execute()
    await db
      .insertInto('oauth_tokens')
      .values({ hash: 't', kind: 'access', grant_id: 'g2', family: 'fam', expires_at: now + 1, used_at: null, revoked_at: null, created_at: now, scopes: 'feedback.read', resource: 'http://x/mcp' })
      .execute()
    await db.deleteFrom('oauth_clients').execute()
    for (const table of ['oauth_requests', 'oauth_grants', 'oauth_codes', 'oauth_tokens'] as const) {
      assert.equal((await db.selectFrom(table).selectAll().execute()).length, 0, table)
    }
  })

  it('005 backfills updated_at from created_at and creates the collaboration tables', async () => {
    const first = new Migrator({
      db,
      provider: { getMigrations: async () => ({ '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004 }) },
    })
    assert.equal((await first.migrateToLatest()).error, undefined)
    const now = Date.now()
    await db
      .insertInto('users')
      .values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@example.com', email_verified: 1, name: 'A', created_at: now })
      .execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'P', public_key: 'pk_1', retention_days: 90, created_at: now }).execute()
    await db
      .insertInto('feedback_items')
      .values({
        id: 'f1', project_id: 'p1', client_report_id: 'c1', reporter_id: 'u1', note: 'n', url: 'https://x',
        captured_at: now, release: null, blob_key: 'k', created_at: 1234,
      })
      .execute()
    await migrateToLatest(db)
    const item = await db.selectFrom('feedback_items').selectAll().executeTakeFirstOrThrow()
    assert.equal(item.updated_at, 1234)
    assert.equal(item.preview_url, null)
    assert.equal(item.approved_by, null)
    assert.equal(item.approved_at, null)

    await db
      .insertInto('feedback_comments')
      .values({ id: 'm1', item_id: 'f1', author_kind: 'user', author_user_id: 'u1', author_label: 'A', body: 'hi', created_at: now })
      .execute()
    await db
      .insertInto('comment_attachments')
      .values({ id: 'a1', item_id: 'f1', grant_id: 'g', comment_id: null, blob_key: 'k', content_type: 'image/png', size: 1, created_at: now })
      .execute()
    await db.deleteFrom('feedback_items').execute()
    for (const table of ['feedback_comments', 'comment_attachments'] as const) {
      assert.equal((await db.selectFrom(table).selectAll().execute()).length, 0, table)
    }
  })

  it('creates the collaboration tables on a fresh database', async () => {
    await migrateToLatest(db)
    assert.deepEqual(await db.selectFrom('feedback_comments').selectAll().execute(), [])
    assert.deepEqual(await db.selectFrom('comment_attachments').selectAll().execute(), [])
  })

  it('006 adds agent_activity on upgrade from 005 and on a fresh database, and cascades with the item', async () => {
    const first = new Migrator({
      db,
      provider: { getMigrations: async () => ({ '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004, '005_collaboration': m005 }) },
    })
    assert.equal((await first.migrateToLatest()).error, undefined)
    const now = Date.now()
    await db
      .insertInto('users')
      .values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@example.com', email_verified: 1, name: 'A', created_at: now })
      .execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'P', public_key: 'pk_1', retention_days: 90, created_at: now }).execute()
    await db
      .insertInto('feedback_items')
      .values({
        id: 'f1', project_id: 'p1', client_report_id: 'c1', reporter_id: 'u1', note: 'n', url: 'https://x',
        captured_at: now, release: null, blob_key: 'k', created_at: now,
      })
      .execute()
    await migrateToLatest(db)
    assert.deepEqual(await db.selectFrom('agent_activity').selectAll().execute(), [])
    await db.insertInto('agent_activity').values({ item_id: 'f1', state: 'thinking', detail: null, since: now, heartbeat_at: now }).execute()
    await assert.rejects(db.insertInto('agent_activity').values({ item_id: 'f1', state: 'testing', detail: null, since: now, heartbeat_at: now }).execute(), /UNIQUE|PRIMARY/)
    await assert.rejects(db.insertInto('agent_activity').values({ item_id: 'nope', state: 'testing', detail: null, since: now, heartbeat_at: now }).execute(), /FOREIGN/)
    await db.deleteFrom('feedback_items').execute()
    assert.equal((await db.selectFrom('agent_activity').selectAll().execute()).length, 0)
  })

  it('007 turns every request into a first report comment, idempotently, without touching items', async () => {
    const first = new Migrator({
      db,
      provider: {
        getMigrations: async () => ({
          '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004,
          '005_collaboration': m005, '006_agent_activity': m006,
        }),
      },
    })
    assert.equal((await first.migrateToLatest()).error, undefined)
    const now = 1_000_000
    const user = (id: string, name: string, email: string) =>
      db.insertInto('users').values({ id, issuer: 'i', subject: id, email, email_verified: 1, name, created_at: now }).execute()
    await user('u1', 'Ada', 'ada@example.com')
    await user('u2', '', 'nameless@example.com')
    await user('u3', 'Gone', 'gone@example.com')
    await db.insertInto('projects').values({ id: 'p1', name: 'P', public_key: 'pk_1', retention_days: 90, created_at: now }).execute()
    const longNote = 'x'.repeat(10_000)
    const items = [
      { id: 'f1', reporter_id: 'u1', note: 'one [1]', release: 'v1', capture_count: 2, created_at: 100 },
      { id: 'f2', reporter_id: 'u2', note: 'two', release: null, capture_count: 0, created_at: 200 },
      { id: 'f3', reporter_id: 'u3', note: longNote, release: null, capture_count: 1, created_at: 300 },
      { id: 'f4', reporter_id: 'u1', note: 'four', release: 'v2', capture_count: 0, created_at: 400 },
    ]
    for (const i of items) {
      await db
        .insertInto('feedback_items')
        .values({
          ...i, project_id: 'p1', client_report_id: `c-${i.id}`, url: `https://x/${i.id}`, captured_at: i.created_at + 5,
          blob_key: `projects/p1/reports/${i.id}.json.gz`, updated_at: i.created_at,
        })
        .execute()
    }
    const comment = (id: string, item_id: string, created_at: number) =>
      db.insertInto('feedback_comments').values({ id, item_id, author_kind: 'user', author_user_id: 'u1', author_label: 'Ada', body: id, created_at } as never).execute()
    await comment('later', 'f1', 150)
    await comment('earlier-id', 'f2', 200) // same created_at as the item; id sorts before 'f2'
    await comment('zzz-tie', 'f4', 400) // same created_at, id sorts after
    // A reporter whose user row was removed (FKs are off for the removal only).
    await sql`PRAGMA foreign_keys = OFF`.execute(db)
    await sql`DELETE FROM users WHERE id = 'u3'`.execute(db)
    await sql`PRAGMA foreign_keys = ON`.execute(db)
    // The pre-007 comment rows carry no report fields at all.
    const itemsBefore = await db.selectFrom('feedback_items').selectAll().orderBy('id').execute()

    await migrateToLatest(db)

    const reports = await db.selectFrom('feedback_comments').selectAll().where('kind', '=', 'report').orderBy('id').execute()
    assert.deepEqual(reports.map((r) => r.id), ['f1', 'f2', 'f3', 'f4'])
    for (const r of reports) {
      const i = items.find((x) => x.id === r.id)!
      assert.equal(r.item_id, i.id)
      assert.equal(r.author_kind, 'user')
      assert.equal(r.author_user_id, i.reporter_id)
      assert.equal(r.body, i.note)
      assert.equal(r.report_blob_key, `projects/p1/reports/${i.id}.json.gz`)
      assert.equal(r.capture_count, i.capture_count)
      assert.equal(r.page_url, `https://x/${i.id}`)
      assert.equal(r.captured_at, i.created_at + 5)
      assert.equal(r.release, i.release)
      assert.equal(r.client_report_id, `c-${i.id}`)
      assert.equal(r.created_at, i.created_at)
    }
    assert.deepEqual(reports.map((r) => r.author_label), ['Ada', 'nameless@example.com', 'Reporter', 'Ada'])
    assert.equal(reports.find((r) => r.id === 'f3')?.body.length, 10_000)
    // Plain comments stay plain.
    const plain = await db.selectFrom('feedback_comments').selectAll().where('id', 'in', ['later', 'earlier-id', 'zzz-tie']).execute()
    assert.ok(plain.every((c) => c.kind === 'comment' && c.report_blob_key === null && c.capture_count === 0 && c.client_report_id === null))

    // The report comment sorts first, also on equal timestamps.
    const repo = createFeedbackRepo(db)
    assert.deepEqual((await repo.listComments('f1')).map((c) => c.id), ['f1', 'later'])
    assert.deepEqual((await repo.listComments('f2')).map((c) => c.id), ['f2', 'earlier-id'])
    assert.deepEqual((await repo.listComments('f4')).map((c) => c.id), ['f4', 'zzz-tie'])
    assert.deepEqual((await repo.listComments('f3')).map((c) => c.kind), ['report'])

    // Items are untouched.
    // 009 adds a column, which is null on every existing row.
    const itemsAfter = (await db.selectFrom('feedback_items').selectAll().orderBy('id').execute()).map(
      ({ preview_status, title, claude_at, ...rest }) => (assert.deepEqual([preview_status, title, claude_at], [null, null, null]), rest),
    )
    assert.deepEqual(itemsAfter, itemsBefore.map((r) => ({ ...r })))

    // Running the backfill again adds nothing.
    await BACKFILL_REPORT_COMMENTS.execute(db)
    assert.equal((await db.selectFrom('feedback_comments').selectAll().execute()).length, 7)

    // The unique index only covers non-null client report ids.
    await assert.rejects(
      db.insertInto('feedback_comments').values({ id: 'dup', item_id: 'f1', author_kind: 'user', author_user_id: 'u1', author_label: 'A', body: 'b', created_at: 1, kind: 'report', client_report_id: 'c-f1' }).execute(),
      /UNIQUE/,
    )
    await db.insertInto('feedback_comments').values({ id: 'n1', item_id: 'f1', author_kind: 'user', author_user_id: 'u1', author_label: 'A', body: 'b', created_at: 1 }).execute()
    await db.insertInto('feedback_comments').values({ id: 'n2', item_id: 'f1', author_kind: 'user', author_user_id: 'u1', author_label: 'A', body: 'b', created_at: 1 }).execute()
  })

  it('007 creates no comments on a fresh database', async () => {
    await migrateToLatest(db)
    assert.deepEqual(await db.selectFrom('feedback_comments').selectAll().execute(), [])
  })

  it('008 adds preview columns to upload_tokens, keeps old rows ordinary, and cascades with the request', async () => {
    await migrateToLatest(db)
    const now = Date.now()
    await db.insertInto('users').values({ id: 'u1', issuer: 'iss', subject: 'sub', email: 'a@example.com', email_verified: 1, name: 'A', created_at: now }).execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'Shop', public_key: 'pk_1', retention_days: null, created_at: now }).execute()
    await db
      .insertInto('feedback_items')
      .values({ id: 'f1', project_id: 'p1', client_report_id: 'c1', reporter_id: 'u1', note: 'n', url: 'https://x', captured_at: now, release: null, blob_key: 'k', created_at: now })
      .execute()
    const base = { user_id: 'u1', project_id: 'p1', expires_at: now + 1, revoked_at: null, created_at: now }
    await db.insertInto('upload_tokens').values({ id: 't1', hash: 'h1', ...base }).execute()
    await db.insertInto('upload_tokens').values({ id: 't2', hash: 'h2', ...base, item_id: 'f1', audience_origin: 'https://p.example' }).execute()
    const rows = await db.selectFrom('upload_tokens').selectAll().orderBy('id').execute()
    assert.deepEqual(rows.map((r) => [r.item_id, r.audience_origin, r.report_count]), [[null, null, 0], ['f1', 'https://p.example', 0]])
    await assert.rejects(db.insertInto('upload_tokens').values({ id: 't3', hash: 'h3', ...base, item_id: 'nope' }).execute())
    await db.deleteFrom('feedback_items').where('id', '=', 'f1').execute()
    assert.deepEqual((await db.selectFrom('upload_tokens').select('id').execute()).map((r) => r.id), ['t1'])
  })

  it('011 keeps existing comments, without answers', async () => {
    const before = new Migrator({
      db,
      provider: { getMigrations: async () => ({ '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004, '005_collaboration': m005, '006_agent_activity': m006 }) },
    })
    await before.migrateToLatest()
    await sql`INSERT INTO users (id, issuer, subject, email, email_verified, name, created_at) VALUES ('u1', 'iss', 'sub', 'a@example.com', 1, 'A', 1)`.execute(db)
    await sql`INSERT INTO projects (id, name, public_key, retention_days, created_at) VALUES ('p1', 'Shop', 'pk_1', NULL, 1)`.execute(db)
    await sql`INSERT INTO feedback_items (id, project_id, client_report_id, reporter_id, note, url, captured_at, release, blob_key, created_at) VALUES ('f1', 'p1', 'c1', 'u1', 'n', 'https://x', 1, NULL, 'k', 1)`.execute(db)
    await sql`INSERT INTO feedback_comments (id, item_id, author_kind, author_user_id, author_label, body, created_at) VALUES ('old', 'f1', 'agent', 'u1', 'Claude', 'Which?', 1)`.execute(db)
    await migrateToLatest(db)
    const rows = await db.selectFrom('feedback_comments').select(['id', 'body', 'answers']).where('id', '=', 'old').execute()
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ id: 'old', body: 'Which?', answers: null }])
  })

  it('012 keeps existing activity rows, with no hold, and adds project_agent', async () => {
    const before = new Migrator({
      db,
      provider: { getMigrations: async () => ({ '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004, '005_collaboration': m005, '006_agent_activity': m006 }) },
    })
    await before.migrateToLatest()
    await sql`INSERT INTO users (id, issuer, subject, email, email_verified, name, created_at) VALUES ('u1', 'iss', 'sub', 'a@example.com', 1, 'A', 1)`.execute(db)
    await sql`INSERT INTO projects (id, name, public_key, retention_days, created_at) VALUES ('p1', 'Shop', 'pk_1', NULL, 1)`.execute(db)
    await sql`INSERT INTO feedback_items (id, project_id, client_report_id, reporter_id, note, url, captured_at, release, blob_key, created_at) VALUES ('f1', 'p1', 'c1', 'u1', 'n', 'https://x', 1, NULL, 'k', 1)`.execute(db)
    await sql`INSERT INTO agent_activity (item_id, state, detail, since, heartbeat_at) VALUES ('f1', 'testing', 'd', 5, 6)`.execute(db)
    await migrateToLatest(db)
    const rows = await db.selectFrom('agent_activity').selectAll().execute()
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ item_id: 'f1', state: 'testing', detail: 'd', since: 5, heartbeat_at: 6, hold_reason: null, hold_until: null, run_anyway_at: null }])
    await db.insertInto('project_agent').values({ project_id: 'p1', five_hour_mark: 60, ahead_of_pace: 15, usage: null }).execute()
    await db.deleteFrom('projects').where('id', '=', 'p1').execute()
    assert.deepEqual(await db.selectFrom('project_agent').selectAll().execute(), [])
  })

  it('013 adds deployments, removed with their request', async () => {
    await migrateToLatest(db)
    await db.insertInto('users').values({ id: 'u1', issuer: 'iss', subject: 'sub', email: 'a@example.com', email_verified: 1, name: 'A', created_at: 1 }).execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'Shop', public_key: 'pk_1', retention_days: null, created_at: 1 }).execute()
    await db.insertInto('feedback_items').values({ id: 'f1', project_id: 'p1', client_report_id: 'c1', reporter_id: 'u1', note: 'n', url: 'https://x', captured_at: 1, release: null, blob_key: 'k', created_at: 1 }).execute()
    await db.insertInto('deployments').values({ item_id: 'f1', merge_commit: 'a'.repeat(40), merged_at: 2, release: null, dev_live_at: null, production_live_at: null }).execute()
    const row = await db.selectFrom('deployments').selectAll().executeTakeFirstOrThrow()
    assert.deepEqual([row.dev_live, row.production_live], [0, 0])
    await db.deleteFrom('feedback_items').where('id', '=', 'f1').execute()
    assert.deepEqual(await db.selectFrom('deployments').selectAll().execute(), [])
  })

  it('016 keeps existing comments and answers, with the reply fields empty', async () => {
    const db = createKysely<DB>(openDatabase(':memory:'))
    await migrateToLatest(db)
    await db.insertInto('projects').values({ id: 'p1', name: 'p', public_key: 'pk', retention_days: 90, created_at: 1 }).execute()
    await db.insertInto('users').values({ id: 'u1', issuer: 'i', subject: 's', email: 'a@b.c', email_verified: 1, name: 'A', created_at: 1 } as never).execute()
    await db
      .insertInto('feedback_items')
      .values({ id: 'f1', project_id: 'p1', client_report_id: 'c', reporter_id: 'u1', note: 'n', url: 'u', captured_at: 1, blob_key: 'b', capture_count: 0, created_at: 1, updated_at: 1 } as never)
      .execute()
    await db.insertInto('feedback_comments').values({ id: 'c1', item_id: 'f1', author_kind: 'agent', author_user_id: 'u1', author_label: 'Nooted runner', body: 'Which?', created_at: 1, answers: '["A","B"]' }).execute()
    const comment = await db.selectFrom('feedback_comments').select(['question', 'options', 'summary', 'agent', 'model', 'answers']).executeTakeFirstOrThrow()
    assert.deepEqual({ ...comment }, { question: null, options: null, summary: null, agent: null, model: null, answers: '["A","B"]' })
    assert.equal((await db.selectFrom('feedback_items').select('title').executeTakeFirstOrThrow()).title, null)
    await db.destroy()
  })

  it('014 gives existing projects the default models, with nothing paused', async () => {
    const before = new Migrator({
      db,
      provider: { getMigrations: async () => ({ '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004, '005_collaboration': m005, '006_agent_activity': m006 }) },
    })
    await before.migrateToLatest()
    await sql`INSERT INTO projects (id, name, public_key, retention_days, created_at) VALUES ('p1', 'Shop', 'pk_1', NULL, 1)`.execute(db)
    await migrateToLatest(db)
    const rows = await db.selectFrom('projects').select(['triage_model', 'work_model']).execute()
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ triage_model: 'sonnet', work_model: 'opus' }])
    assert.deepEqual(await db.selectFrom('agent_pause').selectAll().execute(), [])
  })

  it('015 moves existing projects to OpenCode Go with DeepSeek, and no request to Claude', async () => {
    const before = new Migrator({
      db,
      provider: { getMigrations: async () => ({ '001_init': m001, '002_capture_count': m002, '003_oauth': m003, '004_oauth_token_binding': m004, '005_collaboration': m005, '006_agent_activity': m006 }) },
    })
    await before.migrateToLatest()
    await sql`INSERT INTO projects (id, name, public_key, retention_days, created_at) VALUES ('p1', 'Shop', 'pk_1', NULL, 1)`.execute(db)
    await migrateToLatest(db)
    const rows = await db.selectFrom('projects').select(['provider', 'go_triage_model', 'go_work_model']).execute()
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ provider: 'opencode_go', go_triage_model: 'deepseek-v4.1-flash', go_work_model: 'deepseek-v4.1-flash' }])
  })

  it('009 adds a nullable preview_status to feedback_items', async () => {
    await migrateToLatest(db)
    const now = Date.now()
    await db.insertInto('users').values({ id: 'u1', issuer: 'iss', subject: 'sub', email: 'a@example.com', email_verified: 1, name: 'A', created_at: now }).execute()
    await db.insertInto('projects').values({ id: 'p1', name: 'Shop', public_key: 'pk_1', retention_days: null, created_at: now }).execute()
    const base = { project_id: 'p1', reporter_id: 'u1', note: 'n', url: 'https://x', captured_at: now, release: null, blob_key: 'k', created_at: now }
    await db.insertInto('feedback_items').values({ id: 'f1', client_report_id: 'c1', ...base }).execute()
    await db.insertInto('feedback_items').values({ id: 'f2', client_report_id: 'c2', ...base, preview_status: 'ready' }).execute()
    const rows = await db.selectFrom('feedback_items').select(['id', 'preview_status']).orderBy('id').execute()
    assert.deepEqual(rows.map((r) => r.preview_status), [null, 'ready'])
  })
})
