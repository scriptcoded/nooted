import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { NeedsLoginError, authFileFor, login } from './auth.ts'
import { createClientRegistry } from './clients.ts'
import type { ClientRegistry } from './clients.ts'
import { startFakeNooted } from './fake-nooted.ts'
import type { FakeNooted } from './fake-nooted.ts'

let dir: string
let a: FakeNooted
let b: FakeNooted
let reg: ClientRegistry
let logs: string[]
const browser = async (url: string) => {
  await fetch(url)
  return true
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'runner-clients-'))
  a = await startFakeNooted()
  b = await startFakeNooted()
  logs = []
  for (const f of [a, b]) await login({ url: f.origin, authFile: authFileFor(join(dir, 'auth'), f.origin), log: () => {}, openBrowser: browser })
  reg = createClientRegistry({ authDir: join(dir, 'auth'), trustedOrigins: [a.origin, b.origin], log: (m) => logs.push(m) })
})
afterEach(async () => {
  await reg.close()
  await a.close()
  await b.close()
  rmSync(dir, { recursive: true, force: true })
})

describe('client registry', () => {
  it('returns one lazy client per origin, each with its own tokens', async () => {
    assert.equal(reg.clientFor(a.origin), reg.clientFor(a.origin + '/'))
    assert.notEqual(reg.clientFor(a.origin), reg.clientFor(b.origin))
    await reg.clientFor(a.origin).listProjects()
    await reg.clientFor(b.origin).listProjects()
    assert.equal(a.calls.length > 0 && b.calls.length > 0, true)
    assert.notEqual(a.tokenRequests.length, 0)
    assert.deepEqual(reg.origins(), [a.origin, b.origin])
  })

  it('refuses an untrusted origin', () => {
    assert.throws(() => reg.clientFor('https://evil.example'), /not trusted/)
  })

  it('a failing refresh marks only that origin needs_login', async () => {
    a.expiresIn = 1
    b.expiresIn = 1
    // fresh logins so the stored tokens are short-lived
    for (const f of [a, b]) await login({ url: f.origin, authFile: authFileFor(join(dir, 'auth'), f.origin), log: () => {}, openBrowser: browser })
    a.failRefresh = true
    await assert.rejects(reg.guard(a.origin, (c) => c.listProjects()), NeedsLoginError)
    assert.equal(reg.status(a.origin).state, 'needs_login')
    assert.equal(reg.status(b.origin).state, 'ok')
    await reg.guard(b.origin, (c) => c.listProjects())
    assert.equal(reg.status(b.origin).state, 'ok')
    assert.deepEqual(Object.keys(reg.statuses()).sort(), [a.origin, b.origin].sort())

    // a fresh login clears it on the next successful call
    a.failRefresh = false
    a.expiresIn = 3600
    await login({ url: a.origin, authFile: authFileFor(join(dir, 'auth'), a.origin), log: () => {}, openBrowser: browser })
    await reg.guard(a.origin, (c) => c.listProjects())
    assert.equal(reg.status(a.origin).state, 'ok')
  })

  it('guard marks on NeedsLoginError, rethrows other errors untouched, clears on success', async () => {
    await assert.rejects(reg.guard(a.origin, async () => Promise.reject(new NeedsLoginError('x'))), NeedsLoginError)
    assert.equal(reg.status(a.origin).state, 'needs_login')
    assert.match(reg.status(a.origin).detail ?? '', /Not signed in/)
    await assert.rejects(reg.guard(b.origin, async () => Promise.reject(new Error('boom'))), /boom/)
    assert.equal(reg.status(b.origin).state, 'ok')
    assert.equal(await reg.guard(a.origin, async () => 7), 7)
    assert.equal(reg.status(a.origin).state, 'ok')
    reg.markNeedsLogin(b.origin, new Error('gone'))
    reg.clearNeedsLogin(b.origin)
    assert.equal(reg.status(b.origin).state, 'ok')
  })

  it('reports transitions through onOriginStatus (set, changed detail, cleared) and nothing else', async () => {
    const seen: Array<[string, string, string | undefined]> = []
    const r = createClientRegistry({
      authDir: join(dir, 'empty2'),
      trustedOrigins: [a.origin],
      log: () => {},
      onOriginStatus: (o, st) => void seen.push([o, st.state, st.detail]),
    })
    r.clearNeedsLogin(a.origin) // nothing to clear: no event
    r.markNeedsLogin(a.origin, new Error('x'))
    r.markNeedsLogin(a.origin, new Error('x')) // unchanged: no event
    r.markNeedsLogin(a.origin, new Error('y'))
    r.clearNeedsLogin(a.origin)
    assert.deepEqual(seen, [
      [a.origin, 'needs_login', 'x'],
      [a.origin, 'needs_login', 'y'],
      [a.origin, 'ok', undefined],
    ])
    await r.close()
  })

  it('does not use one origin credentials for another', async () => {
    const other = createClientRegistry({ authDir: join(dir, 'empty'), trustedOrigins: [a.origin], log: () => {} })
    await assert.rejects(other.clientFor(a.origin).listProjects(), NeedsLoginError)
    await other.close()
  })
})
