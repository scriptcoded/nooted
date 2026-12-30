import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { chromiumPathOf, defaultPaths, loadConfig, trustedOrigins } from './config.ts'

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

  it('accepts git addresses beside paths and keeps the first of equal ones', () => {
    const addresses = ['https://GitHub.com/acme/shop.git', 'ssh://git@host:22/a/b', 'git@github.com:acme/other.git', 'file:///srv/r.git']
    const again = ['https://github.com/acme/shop/', 'git@GitHub.com:acme/other', 'file:///srv/r']
    assert.deepEqual(loadConfig(write({ repos: [repo, ...addresses, ...again] })).repos, [repo, ...addresses])
  })

  it('loads the README example config (its own paths swapped for a real repo)', () => {
    const readme = readFileSync(join(import.meta.dirname, '../../../README.md'), 'utf8')
    const section = readme.slice(readme.indexOf('## Agent runner'))
    const example = /### Configuration[\s\S]*?```json\n([\s\S]*?)```/.exec(section)![1]!
    const c = loadConfig(write(JSON.parse(example.replaceAll(/\/home\/me\/code\/\w+/g, repo))))
    assert.ok(c.repos.includes('https://github.com/acme/shop.git'))
    assert.ok(c.repos.includes(repo))
  })

  it('rejects secrets in an address without repeating them', () => {
    for (const address of [
      'https://s3cret@github.com/a/b',
      'https://user:s3cret@github.com/a/b',
      'https://user:s3c/ret@github.com/a/b',
      'ssh://git:s3cret@host/a',
      'user:s3cret@host:a/b',
      'user:s3cret@host/a',
      'http://user:s3cret@host/a',
      'https://user:s3cret@host/a b',
    ]) {
      assert.throws(
        () => loadConfig(write({ repos: [address] })),
        (e: Error) => /repo address/.test(e.message) && !/s3c/.test(e.message),
        address,
      )
    }
    assert.throws(
      () => loadConfig(write({ url: 'http://x.io', projects: [{ id: 'p', repo: 'https://user:s3cret@host/a' }] })),
      (e: Error) => /absolute/.test(e.message) && !e.message.includes('s3cret'),
    )
  })

  it('rejects other transports, a leading dash and control characters', () => {
    for (const address of [
      'http://host/a',
      'git://host/a',
      'ext::sh -c id',
      'foo::bar',
      '-oProxyCommand=id@host:a',
      '--upload-pack=id',
      'https://host/a\nb',
      'git@host:a\u0000',
      'ssh://-oProxyCommand=id/a',
      'https://host',
    ]) {
      assert.throws(() => loadConfig(write({ repos: [address] })), /repo address/, JSON.stringify(address))
    }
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

describe('chromiumPathOf', () => {
  const env = { NOOTED_CHROMIUM_PATH: '/opt/chromium/headless_shell' }
  it('takes NOOTED_CHROMIUM_PATH when the config names none', () => {
    assert.equal(chromiumPathOf({}, env), '/opt/chromium/headless_shell')
    assert.equal(chromiumPathOf({}, {}), undefined)
    assert.equal(chromiumPathOf({}, { NOOTED_CHROMIUM_PATH: '' }), undefined)
  })
  it('lets the config win', () => {
    assert.equal(chromiumPathOf(loadConfig(write({ repos: [repo], chromiumPath: '/usr/bin/chromium' })), env), '/usr/bin/chromium')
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

describe('previewDomain', () => {
  const credentials = join(dir, 'tunnel.json')
  writeFileSync(credentials, JSON.stringify({ TunnelID: '0b5c6f2a-1d3e-4a7b-9c8d-2e4f6a8b0c1d', TunnelSecret: 'c2VjcmV0' }))
  const bad = join(dir, 'bad.json')
  writeFileSync(bad, '{"TunnelSecret":"c2VjcmV0"')
  const load = (previewDomain: unknown) => loadConfig(write({ url: 'http://x.io', projects: [{ id: 'p1', repo }], previewDomain }))

  it('is optional and lowercases the domain', () => {
    assert.equal(loadConfig(write({ url: 'http://x.io', projects: [{ id: 'p1', repo }] })).previewDomain, undefined)
    assert.deepEqual(load({ domain: 'Previews-1.Example.COM', credentialsFile: credentials }).previewDomain, { domain: 'previews-1.example.com', credentialsFile: credentials })
  })

  it('rejects anything but a bare domain', () => {
    for (const domain of ['', 'localhost', 'https://example.com', 'example.com/', 'example.com:443', '*.example.com', '.example.com', 'example.com.', '-a.com', 'a b.com', '10.0.0.1']) {
      assert.throws(() => load({ domain, credentialsFile: credentials }), /previewDomain\.domain/, domain)
    }
    assert.throws(() => load({ domain: 'example.com', credentialsFile: credentials, extra: 1 }), /extra/)
    assert.throws(() => load({ domain: 'example.com' }), /previewDomain\.credentialsFile/)
  })

  it('names the credentials field for an unusable file without printing it', () => {
    for (const file of [join(dir, 'missing.json'), bad, 'relative.json']) {
      assert.throws(
        () => load({ domain: 'example.com', credentialsFile: file }),
        (e: Error) => e.message.includes('previewDomain.credentialsFile') && !e.message.includes('c2VjcmV0'),
      )
    }
  })
})
