import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { auth } from '@modelcontextprotocol/sdk/client/auth.js'
import { NeedsLoginError, RUNNER_SCOPE, adoptLegacyAuth, authFileFor, createFileAuthProvider, login } from './auth.ts'
import { originSlug } from './origin.ts'
import { startFakeNooted } from './fake-nooted.ts'
import type { FakeNooted } from './fake-nooted.ts'

let dir: string
let fake: FakeNooted
let authFile: string
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'runner-auth-'))
  authFile = join(dir, 'sub', 'auth.json')
  fake = await startFakeNooted()
})
afterEach(async () => {
  await fake.close()
  rmSync(dir, { recursive: true, force: true })
})

/** Opens the authorization URL like a browser that already approved: follows the redirect to the loopback. */
const approvingBrowser = async (url: string) => {
  await fetch(url)
  return true
}

describe('login', () => {
  it('registers, runs PKCE, requests exactly the three scopes and stores 0600 tokens', async () => {
    const logs: string[] = []
    await login({ url: fake.mcpUrl, authFile, log: (m) => logs.push(m), openBrowser: approvingBrowser })

    assert.equal(fake.registrations.length, 1)
    const reg = fake.registrations[0]!
    assert.deepEqual(reg.grant_types, ['authorization_code', 'refresh_token'])
    assert.equal(reg.token_endpoint_auth_method, 'none')
    assert.match((reg.redirect_uris as string[])[0]!, /^http:\/\/127\.0\.0\.1:\d+\/callback$/)

    const q = fake.authorizeQueries[0]!
    assert.equal(q.get('scope'), RUNNER_SCOPE)
    assert.equal(q.get('code_challenge_method'), 'S256')
    assert.ok(logs.some((l) => l.includes('/oauth/authorize')))

    const file = JSON.parse(readFileSync(authFile, 'utf8'))
    assert.ok(file.tokens.access_token)
    assert.ok(file.tokens.refresh_token)
    assert.ok(file.clientInformation.client_id)
    assert.equal(statSync(authFile).mode & 0o777, 0o600)
  })

  it('still prints the URL when the browser cannot be opened, and fails on timeout', async () => {
    const logs: string[] = []
    await assert.rejects(
      login({ url: fake.mcpUrl, authFile, log: (m) => logs.push(m), openBrowser: async () => false, timeoutMs: 50 }),
      /Timed out/,
    )
    assert.ok(logs.some((l) => l.includes('/oauth/authorize')))
  })

  it('reports an authorization error from the redirect', async () => {
    await assert.rejects(
      login({
        url: fake.mcpUrl,
        authFile,
        log: () => {},
        openBrowser: async (url) => {
          const u = new URL(url)
          const back = new URL(u.searchParams.get('redirect_uri')!)
          back.searchParams.set('error', 'access_denied')
          back.searchParams.set('state', u.searchParams.get('state')!)
          await fetch(back)
          return true
        },
      }),
      /access_denied/,
    )
  })
})

describe('file provider refresh', () => {
  const headless = () => createFileAuthProvider({ authFile, redirectUrl: 'http://127.0.0.1/callback' })

  it('refreshes with the stored refresh token and keeps mode 0600', async () => {
    await login({ url: fake.mcpUrl, authFile, log: () => {}, openBrowser: approvingBrowser })
    const before = JSON.parse(readFileSync(authFile, 'utf8')).tokens.refresh_token
    const provider = headless()
    assert.equal(await auth(provider, { serverUrl: fake.mcpUrl }), 'AUTHORIZED')
    const after = JSON.parse(readFileSync(authFile, 'utf8')).tokens.refresh_token
    assert.notEqual(before, after)
    assert.equal(fake.tokenRequests.at(-1)!.get('grant_type'), 'refresh_token')
    assert.equal(statSync(authFile).mode & 0o777, 0o600)
    assert.ok(provider.accessTokenExpiresAt()! > Date.now())
  })

  it('throws NeedsLoginError when the refresh is rejected', async () => {
    await login({ url: fake.mcpUrl, authFile, log: () => {}, openBrowser: approvingBrowser })
    fake.failRefresh = true
    await assert.rejects(auth(headless(), { serverUrl: fake.mcpUrl }), (e) => e instanceof NeedsLoginError && /login/.test(e.message))
    assert.equal(headless().hasTokens(), false)
  })
})

describe('per-origin auth storage', () => {
  const A = 'https://a.example'
  const B = 'https://b.example'
  const tokens = { access_token: 'acc', token_type: 'Bearer', refresh_token: 'ref' }

  it('derives the path from the origin slug', () => {
    assert.equal(authFileFor('/x/auth', A), `/x/auth/${originSlug(A)}.json`)
  })

  it('writes 0600 files in a 0700 dir and stamps the origin', () => {
    const authDir = join(dir, 'auth')
    const file = authFileFor(authDir, A)
    createFileAuthProvider({ authFile: file, origin: A, redirectUrl: 'http://127.0.0.1/cb' }).saveTokens(tokens)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(authDir).mode & 0o777, 0o700)
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).origin, A)
  })

  it('ignores a file stamped for another origin and tolerates an unstamped one', () => {
    const file = join(dir, 'f.json')
    writeFileSync(file, JSON.stringify({ origin: B, tokens }))
    const p = (origin: string) => createFileAuthProvider({ authFile: file, origin, redirectUrl: 'http://127.0.0.1/cb' })
    assert.equal(p(A).hasTokens(), false)
    assert.equal(p(B).hasTokens(), true)
    writeFileSync(file, JSON.stringify({ tokens }))
    assert.equal(p(A).hasTokens(), true)
  })

  describe('adoptLegacyAuth', () => {
    const setup = () => {
      const legacyFile = join(dir, 'auth.json')
      const authDir = join(dir, 'auth')
      writeFileSync(legacyFile, JSON.stringify({ tokens }), { mode: 0o600 })
      const logs: string[] = []
      return { legacyFile, authDir, logs, log: (m: string) => logs.push(m) }
    }

    it('moves the file for a trusted origin, stamps it, and is idempotent', () => {
      const s = setup()
      const opts = { legacyFile: s.legacyFile, authDir: s.authDir, legacyOrigin: A, trustedOrigins: [A], log: s.log }
      assert.equal(adoptLegacyAuth(opts), true)
      assert.equal(existsSync(s.legacyFile), false)
      const target = authFileFor(s.authDir, A)
      assert.equal(statSync(target).mode & 0o777, 0o600)
      assert.equal(statSync(s.authDir).mode & 0o777, 0o700)
      assert.equal(JSON.parse(readFileSync(target, 'utf8')).origin, A)
      assert.equal(JSON.parse(readFileSync(target, 'utf8')).tokens.access_token, 'acc')
      assert.equal(createFileAuthProvider({ authFile: target, origin: A, redirectUrl: 'http://127.0.0.1/cb' }).hasTokens(), true)
      assert.equal(adoptLegacyAuth(opts), false)
      assert.equal(s.logs.length, 1)
    })

    it('leaves the file alone and says so for an untrusted or unknown origin', () => {
      const s = setup()
      assert.equal(adoptLegacyAuth({ legacyFile: s.legacyFile, authDir: s.authDir, legacyOrigin: A, trustedOrigins: [B], log: s.log }), false)
      assert.equal(adoptLegacyAuth({ legacyFile: s.legacyFile, authDir: s.authDir, legacyOrigin: undefined, trustedOrigins: [A], log: s.log }), false)
      assert.deepEqual(JSON.parse(readFileSync(s.legacyFile, 'utf8')), { tokens })
      assert.equal(existsSync(s.authDir), false)
      assert.match(s.logs[0]!, /not a trusted origin/)
    })

    it('never overwrites an existing per-origin file', () => {
      const s = setup()
      mkdirSync(s.authDir, { recursive: true })
      const target = authFileFor(s.authDir, A)
      writeFileSync(target, JSON.stringify({ origin: A, tokens: { ...tokens, access_token: 'new' } }))
      assert.equal(adoptLegacyAuth({ legacyFile: s.legacyFile, authDir: s.authDir, legacyOrigin: A, trustedOrigins: [A], log: s.log }), false)
      assert.equal(JSON.parse(readFileSync(target, 'utf8')).tokens.access_token, 'new')
      assert.equal(existsSync(s.legacyFile), true)
    })
  })
})

describe('login with a pasted redirect URL', () => {
  it('completes from the pasted address when the loopback listener is never reached', async () => {
    const authFile = join(dir, 'auth.json')
    let location = ''
    const logs: string[] = []
    await login({
      url: fake.mcpUrl,
      authFile,
      log: (m) => logs.push(m),
      // The "browser" approves but does NOT follow the redirect to the loopback port (as under WSL).
      openBrowser: async (u) => {
        const res = await fetch(u, { redirect: 'manual' })
        location = res.headers.get('location') ?? ''
        return true
      },
      readRedirect: async () => {
        while (!location) await new Promise((r) => setTimeout(r, 5))
        return location
      },
    })
    assert.ok(createFileAuthProvider({ authFile, redirectUrl: 'http://127.0.0.1/callback' }).hasTokens())
    assert.ok(logs.some((l) => /paste it here/.test(l)))
  })

  it('ignores junk, rejects a wrong state, then accepts the right URL', async () => {
    const authFile = join(dir, 'auth.json')
    let location = ''
    const logs: string[] = []
    const lines: string[] = []
    await login({
      url: fake.mcpUrl,
      authFile,
      log: (m) => logs.push(m),
      openBrowser: async (u) => {
        const res = await fetch(u, { redirect: 'manual' })
        location = res.headers.get('location') ?? ''
        lines.push('not a url', 'http://127.0.0.1:1/other?x=1', location.replace(/state=[^&]+/, 'state=wrong'), location)
        return true
      },
      readRedirect: async () => {
        while (lines.length === 0) await new Promise((r) => setTimeout(r, 5))
        return lines.shift()!
      },
    })
    assert.ok(logs.some((l) => /not a URL/.test(l)))
    assert.ok(logs.some((l) => /not the sign-in redirect/.test(l)))
    assert.ok(logs.some((l) => /state did not match/.test(l)))
    assert.ok(createFileAuthProvider({ authFile, redirectUrl: 'http://127.0.0.1/callback' }).hasTokens())
  })

  it('stops reading when login ends', async () => {
    const authFile = join(dir, 'auth.json')
    let aborted = false
    await assert.rejects(
      login({
        url: fake.mcpUrl,
        authFile,
        log: () => {},
        timeoutMs: 50,
        readRedirect: (signal) =>
          new Promise<string>((_, rej) => {
            signal.addEventListener('abort', () => {
              aborted = true
              rej(new Error('aborted'))
            })
          }),
      }),
      /Timed out/,
    )
    assert.equal(aborted, true)
  })
})
