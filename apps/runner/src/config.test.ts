import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { defaultPaths, loadConfig, trustedOrigins } from './config.ts'

const dir = mkdtempSync(join(tmpdir(), 'runner-config-'))
const repo = join(dir, 'repo')
mkdirSync(join(repo, '.git'), { recursive: true })
const notGit = join(dir, 'plain')
mkdirSync(notGit)

function write(obj: unknown): string {
  const file = join(dir, `c-${Math.random().toString(36).slice(2)}.json`)
  writeFileSync(file, JSON.stringify(obj))
  return file
}

describe('loadConfig', () => {
  it('applies defaults', () => {
    const c = loadConfig(write({ url: 'http://localhost:3000/', projects: [{ id: 'p1', repo }] }))
    assert.equal(c.url, 'http://localhost:3000')
    assert.equal(c.maxActive, 2)
    assert.equal(c.pollIntervalMs, 5000)
    assert.equal(c.commentDebounceMs, 8000)
    assert.equal(c.turnTimeoutMs, 20 * 60_000)
    assert.equal(c.triageTimeoutMs, 5 * 60_000)
    assert.equal(c.portBase, 4900)
    assert.equal(c.portCount, 100)
    assert.equal(c.projects[0]?.remote, 'origin')
  })

  it('rejects unknown keys at both levels', () => {
    assert.throws(() => loadConfig(write({ url: 'http://x.io', projects: [], bogus: 1 })), /bogus/)
    assert.throws(() => loadConfig(write({ url: 'http://x.io', projects: [{ id: 'p', repo, extra: 1 }] })), /extra/)
  })

  it('rejects relative repo paths naming the project', () => {
    assert.throws(
      () => loadConfig(write({ url: 'http://x.io', projects: [{ id: 'p1', name: 'Site', repo: 'rel/path' }] })),
      /Site.*absolute.*rel\/path/,
    )
  })

  it('rejects non-git paths naming project and path', () => {
    assert.throws(
      () => loadConfig(write({ url: 'http://x.io', projects: [{ id: 'p1', repo: notGit }] })),
      (e: Error) => e.message.includes('p1') && e.message.includes(notGit) && /git/.test(e.message),
    )
  })

  it('accepts the new shape and defaults maxCostLimitUsd', () => {
    const c = loadConfig(write({ repos: [repo], origins: ['http://Localhost:3000/', 'http://localhost:3000', 'https://n.example.com:443/x'] }))
    assert.deepEqual(c.repos, [repo])
    assert.deepEqual(c.origins, ['http://localhost:3000', 'https://n.example.com'])
    assert.equal(c.maxCostLimitUsd, 20)
    assert.equal(c.url, undefined)
    assert.deepEqual(c.projects, [])
    assert.equal(loadConfig(write({ repos: [repo], maxCostLimitUsd: 5 })).maxCostLimitUsd, 5)
  })

  it('rejects invalid origins and unknown keys in the new shape', () => {
    assert.throws(() => loadConfig(write({ repos: [repo], origins: ['not a url'] })), /origins/)
    assert.throws(() => loadConfig(write({ repos: [repo], origins: ['ftp://x.io'] })), /http/)
    assert.throws(() => loadConfig(write({ repos: [repo], nope: 1 })), /nope/)
  })

  it('requires something to watch and url with projects', () => {
    assert.throws(() => loadConfig(write({ origins: ['http://x.io'] })), /repos.*projects/)
    assert.throws(() => loadConfig(write({ projects: [{ id: 'p', repo }] })), /url.*required/)
  })

  it('rejects relative and non-git repos entries naming the repo', () => {
    assert.throws(() => loadConfig(write({ repos: ['rel/x'] })), /absolute.*rel\/x/)
    assert.throws(() => loadConfig(write({ repos: [notGit] })), (e: Error) => e.message.includes(notGit) && /git/.test(e.message))
  })

  it('allows a repo in both repos and projects (projects entry is the global override)', () => {
    const c = loadConfig(write({ url: 'http://x.io', repos: [repo], projects: [{ id: 'p', repo }] }))
    assert.equal(c.repos[0], repo)
    assert.equal(c.projects[0]?.repo, repo)
  })

  it('trustedOrigins: explicit origins plus the old-style url', () => {
    const c = loadConfig(write({ url: 'http://x.io/', origins: ['https://a.io'], projects: [{ id: 'p', repo }] }))
    assert.deepEqual(trustedOrigins(c), ['https://a.io', 'http://x.io'])
    assert.deepEqual(trustedOrigins(loadConfig(write({ repos: [repo], origins: ['http://x.io', 'http://X.io'] }))), ['http://x.io'])
    assert.deepEqual(trustedOrigins(loadConfig(write({ repos: [repo] }))), [])
  })

  it('reports a missing file and bad JSON', () => {
    assert.throws(() => loadConfig(join(dir, 'nope.json')), /not found/)
    const bad = join(dir, 'bad.json')
    writeFileSync(bad, '{')
    assert.throws(() => loadConfig(bad), /not valid JSON/)
  })
})

describe('defaultPaths', () => {
  it('honours XDG variables', () => {
    const p = defaultPaths({ XDG_CONFIG_HOME: '/c', XDG_STATE_HOME: '/s', HOME: '/h' })
    assert.equal(p.configFile, '/c/nooted-runner/config.json')
    assert.equal(p.stateFile, '/s/nooted-runner/state.json')
    assert.equal(p.logDir, '/s/nooted-runner/logs')
    assert.equal(p.authDir, '/c/nooted-runner/auth')
    assert.equal(p.authFile, '/c/nooted-runner/auth.json')
  })
  it('falls back to HOME', () => {
    const p = defaultPaths({ HOME: '/h' })
    assert.equal(p.configFile, '/h/.config/nooted-runner/config.json')
    assert.equal(p.stateDir, '/h/.local/state/nooted-runner')
  })
})
