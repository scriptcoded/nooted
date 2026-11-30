import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { createStateStore, projectKey, requestKey, type TrackedRequest } from './state.ts'

const ORIGIN = 'https://nooted.test'

function req(itemId: string, origin = ORIGIN): TrackedRequest {
  return {
    origin, itemId, projectId: 'p', phase: 'triage', branch: null, worktreePath: null,
    sessionId: '00000000-0000-4000-8000-000000000000', slot: null, previewUrl: null,
    reviewedSha: null, handledCommentAt: 0, costUsd: 0, lastError: null, attentionReason: null,
    createdAt: 1, updatedAt: 1,
  }
}

const tmp = () => join(mkdtempSync(join(tmpdir(), 'runner-state-')), 'sub', 'state.json')

describe('state store', () => {
  it('tolerates a missing file', () => {
    const s = createStateStore(tmp())
    assert.deepEqual(s.load(), { version: 2, projects: {}, requests: {} })
  })

  it('writes atomically with mode 0600 and reloads', () => {
    const file = tmp()
    const s = createStateStore(file, () => 99)
    s.load()
    s.put(req('a'))
    s.update(requestKey(ORIGIN, 'a'), { phase: 'review', costUsd: 1.5 })
    s.state.projects[projectKey(ORIGIN, 'p')] = { watermark: { updatedAt: 5, id: 'x' }, startedAt: 2 }
    s.save()
    assert.equal(statSync(file).mode & 0o777, 0o600)
    const s2 = createStateStore(file)
    s2.load()
    const k = requestKey(ORIGIN, 'a')
    assert.equal(s2.get(k)?.phase, 'review')
    assert.equal(s2.get(k)?.updatedAt, 99)
    assert.deepEqual(s2.state.projects[projectKey(ORIGIN, 'p')]?.watermark, { updatedAt: 5, id: 'x' })
    s2.remove(k)
    assert.equal(s2.list().length, 0)
    assert.throws(() => s2.update('zzz', {}), /Unknown/)
  })

  it('a stale temp file (crash mid-write) leaves the old file intact and is overwritten later', () => {
    const file = tmp()
    const s = createStateStore(file)
    s.load()
    s.put(req('a'))
    s.save()
    writeFileSync(`${file}.tmp`, '{"version":2,"proj')
    const s2 = createStateStore(file)
    assert.equal(s2.load() && s2.get(requestKey(ORIGIN, 'a'))?.itemId, 'a')
    s2.put(req('b'))
    s2.save()
    const s3 = createStateStore(file)
    s3.load()
    assert.equal(s3.list().length, 2)
  })

  it('throws clearly on corrupt and newer-version files', () => {
    const file = tmp()
    const s = createStateStore(file)
    s.save()
    writeFileSync(file, '{nope')
    assert.throws(() => createStateStore(file).load(), /corrupt/)
    writeFileSync(file, JSON.stringify({ version: 3, projects: {}, requests: {} }))
    assert.throws(() => createStateStore(file).load(), /newer/)
  })
})

describe('origin sign-in state', () => {
  it('is absent by default, round-trips through the file, and can be forgotten', () => {
    const file = tmp()
    const s = createStateStore(file)
    assert.equal(s.load().origins, undefined)
    s.save()
    assert.equal('origins' in JSON.parse(readFileSync(file, 'utf8')), false)
    s.setOriginSignIn(ORIGIN, { needsLogin: true, detail: 'expired', since: 7 })
    s.save()
    const s2 = createStateStore(file)
    assert.deepEqual(s2.load().origins, { [ORIGIN]: { needsLogin: true, detail: 'expired', since: 7 } })
    s2.setOriginSignIn(ORIGIN, null)
    s2.save()
    const s3 = createStateStore(file)
    assert.deepEqual(s3.load().origins, {})
    s3.setOriginSignIn('https://never.test', null) // forgetting an unknown origin is harmless
  })

  it('loads a version 2 file written before the field existed', () => {
    const file = tmp()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 2, projects: {}, requests: {} }))
    assert.deepEqual(createStateStore(file).load(), { version: 2, projects: {}, requests: {} })
  })
})

describe('state v2 keys', () => {
  it('tracks the same item id on two origins separately', () => {
    const file = tmp()
    const s = createStateStore(file)
    s.load()
    s.put(req('same', 'https://a.test'))
    s.put(req('same', 'https://b.test'))
    s.update(requestKey('https://a.test', 'same'), { phase: 'review' })
    assert.equal(s.list().length, 2)
    assert.equal(s.get(requestKey('https://a.test', 'same'))?.phase, 'review')
    assert.equal(s.get(requestKey('https://b.test', 'same'))?.phase, 'triage')
    s.remove(requestKey('https://a.test', 'same'))
    assert.equal(s.get(requestKey('https://b.test', 'same'))?.origin, 'https://b.test')
  })

  it('update cannot change origin or item id', () => {
    const s = createStateStore(tmp())
    s.load()
    s.put(req('a'))
    const next = s.update(requestKey(ORIGIN, 'a'), { origin: 'https://evil.test', itemId: 'z' } as Partial<TrackedRequest>)
    assert.equal(next.origin, ORIGIN)
    assert.equal(next.itemId, 'a')
  })
})

describe('state migration from version 1', () => {
  const v1 = () => {
    const { origin: _o, ...a } = req('a')
    return {
      version: 1,
      projects: { p: { watermark: { updatedAt: 5, id: 'x' }, startedAt: 2 } },
      requests: { a },
    }
  }

  it('stamps requests and watermarks with the legacy origin and keeps a backup', () => {
    const file = tmp()
    createStateStore(file).save()
    const old = JSON.stringify(v1())
    writeFileSync(file, old)
    const s = createStateStore(file, Date.now, { legacyOrigin: ORIGIN })
    s.load()
    assert.equal(s.state.version, 2)
    assert.equal(s.get(requestKey(ORIGIN, 'a'))?.origin, ORIGIN)
    assert.deepEqual(s.state.projects[projectKey(ORIGIN, 'p')]?.watermark, { updatedAt: 5, id: 'x' })
    assert.equal(readFileSync(`${file}.v1.bak`, 'utf8'), old)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 2)
    // A second load is a plain v2 load and never touches the backup.
    writeFileSync(`${file}.v1.bak`, 'precious')
    createStateStore(file).load()
    assert.equal(readFileSync(`${file}.v1.bak`, 'utf8'), 'precious')
  })

  it('never overwrites an existing backup', () => {
    const file = tmp()
    createStateStore(file).save()
    writeFileSync(`${file}.v1.bak`, 'older backup')
    writeFileSync(file, JSON.stringify(v1()))
    createStateStore(file, Date.now, { legacyOrigin: ORIGIN }).load()
    assert.equal(readFileSync(`${file}.v1.bak`, 'utf8'), 'older backup')
  })

  it('refuses clearly without a legacy origin and changes nothing', () => {
    const file = tmp()
    createStateStore(file).save()
    const old = JSON.stringify(v1())
    writeFileSync(file, old)
    assert.throws(() => createStateStore(file).load(), (e: Error) => e.message.includes(file) && /cannot be migrated/.test(e.message) && /`url`/.test(e.message))
    assert.equal(readFileSync(file, 'utf8'), old)
    assert.equal(existsSync(`${file}.v1.bak`), false)
  })
})
