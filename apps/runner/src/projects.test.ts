import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { clonePath, createCloneManager, createRepoLock } from './clones.ts'
import type { ProjectConfig } from './config.ts'
import { createProjectRegistry, resolveProject } from './projects.ts'
import type { RepoSettings } from './repo-config.ts'
import { createSpawner } from './spawn.ts'

const A = 'http://localhost:3000'
const base = { repo: '/r', trustedOrigins: [A], maxCostLimitUsd: 20, remotes: ['origin'] }
const entry = (o: Partial<ProjectConfig> = {}): ProjectConfig => ({ id: 'g1', repo: '/r', remote: 'origin', ...o })
const settings = (o: Partial<RepoSettings> = {}): RepoSettings => ({ url: A, project: 'p1', ...o })

type Case = { name: string; input: Partial<Parameters<typeof resolveProject>[0]>; expect: Record<string, unknown> | RegExp[] }

const cases: Case[] = [
  { name: 'repo file, trusted origin, defaults', input: { repoSettings: settings() }, expect: { origin: A, projectId: 'p1', costLimitUsd: 10, protectedPaths: [], remote: 'origin' } },
  { name: 'cost default applied', input: { repoSettings: settings(), defaultCostLimitUsd: 3 }, expect: { costLimitUsd: 3 } },
  { name: 'default clamped to ceiling', input: { repoSettings: settings(), maxCostLimitUsd: 4 }, expect: { costLimitUsd: 4 } },
  { name: 'cost below ceiling kept', input: { repoSettings: settings({ costLimitUsd: 5 }) }, expect: { costLimitUsd: 5 } },
  { name: 'repo-supplied cost above ceiling is clamped', input: { repoSettings: settings({ costLimitUsd: 500 }) }, expect: { costLimitUsd: 20 } },
  { name: 'global-entry cost above ceiling is clamped', input: { globalEntry: entry({ costLimitUsd: 99 }), legacyOrigin: A, repoSettings: null }, expect: { costLimitUsd: 20 } },
  { name: 'repo file overrides global per key', input: { globalEntry: entry({ model: 'm1', costLimitUsd: 8 }), legacyOrigin: A, repoSettings: settings({ model: 'm2' }) }, expect: { model: 'm2', costLimitUsd: 8, projectId: 'p1' } },
  { name: 'global value survives when repo omits key', input: { globalEntry: entry({ model: 'm1', name: 'Site' }), legacyOrigin: A, repoSettings: settings() }, expect: { model: 'm1', name: 'Site' } },
  { name: 'extras union, deduped', input: { globalEntry: entry({ protectedPaths: ['a/', 'b/'] }), legacyOrigin: A, repoSettings: settings({ protectedPaths: ['b/', 'c/'] }) }, expect: { protectedPaths: ['a/', 'b/', 'c/'] } },
  { name: 'old-style entry with legacyOrigin', input: { globalEntry: entry({ model: 'm' }), legacyOrigin: A, repoSettings: null }, expect: { origin: A, projectId: 'g1', model: 'm' } },
  { name: 'origin matched by canonical form', input: { repoSettings: settings({ url: 'http://localhost:3000' }), trustedOrigins: ['http://localhost:3000'] }, expect: { origin: A } },
  { name: 'remote from repo file', input: { repoSettings: settings({ remote: 'up' }), remotes: ['origin', 'up'] }, expect: { remote: 'up' } },
  { name: 'deploy carried from the repo file', input: { repoSettings: settings({ deploy: { release: 'push_to_main', production: 'https://x.io/version' } }) }, expect: { deploy: { release: 'push_to_main', production: 'https://x.io/version' } } },
  { name: 'no deploy without the repo file saying so', input: { globalEntry: entry(), legacyOrigin: A, repoSettings: null }, expect: { deploy: undefined } },
  { name: 'untrusted origin', input: { repoSettings: settings({ url: 'https://evil.example' }) }, expect: [/repo \/r uses https:\/\/evil\.example/, /not in `origins`/, /add it to the runner config to trust it/, /logging in does not trust/] },
  { name: 'scheme differs', input: { repoSettings: settings({ url: 'https://localhost:3000' }) }, expect: [/not in `origins`/] },
  { name: 'port differs', input: { repoSettings: settings({ url: 'http://localhost:3001' }) }, expect: [/not in `origins`/] },
  { name: 'legacy origin untrusted', input: { globalEntry: entry(), legacyOrigin: 'http://other.io', repoSettings: null }, expect: [/http:\/\/other\.io.*not in `origins`/] },
  { name: 'nothing configured', input: { repoSettings: null }, expect: [/nothing configured for \/r: add \.nooted\/runner\.yml or a projects entry/] },
  { name: 'old-style entry but no legacyOrigin', input: { globalEntry: entry(), repoSettings: null }, expect: [/nothing configured/] },
  { name: 'unknown remote', input: { repoSettings: settings({ remote: 'nope' }) }, expect: [/remote "nope"/] },
  { name: 'unknown default remote of entry', input: { globalEntry: entry(), legacyOrigin: A, repoSettings: null, remotes: [] }, expect: [/remote "origin"/] },
]

describe('resolveProject', () => {
  for (const c of cases) {
    it(c.name, () => {
      const r = resolveProject({ ...base, repoSettings: null, ...c.input })
      if (Array.isArray(c.expect)) {
        assert.equal(r.ok, false)
        if (!r.ok) {
          assert.equal(r.skip.repo, '/r')
          for (const re of c.expect) assert.match(r.skip.reason, re)
        }
      } else {
        assert.equal(r.ok, true)
        if (r.ok) for (const [k, v] of Object.entries(c.expect)) assert.deepEqual((r.project as Record<string, unknown>)[k], v, k)
      }
    })
  }
})

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim()
const roots: string[] = []
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))
const spawner = createSpawner()

function mkRepo(file?: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-projects-')))
  roots.push(root)
  const remote = join(root, 'remote.git')
  const repo = join(root, 'repo')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: gitEnv })
  execFileSync('git', ['clone', '-q', remote, repo], { env: gitEnv, stdio: 'ignore' })
  writeFileSync(join(repo, 'a.txt'), 'x')
  if (file !== undefined) {
    mkdirSync(join(repo, '.nooted'))
    writeFileSync(join(repo, '.nooted/runner.yml'), file)
  }
  g(repo, 'add', '-A')
  g(repo, 'commit', '-qm', 'init')
  g(repo, 'push', '-q', 'origin', 'main')
  return repo
}
const yml = (project: string, extra = '', url = A) => `url: ${url}\nproject: ${project}\n${extra}`
const cfg = (o: { repos?: string[]; projects?: ProjectConfig[]; origins?: string[]; url?: string }) => ({
  url: o.url,
  repos: o.repos ?? [],
  origins: o.origins ?? [A],
  projects: o.projects ?? [],
  maxCostLimitUsd: 20,
})

describe('project registry', () => {
  it('resolves several repos; one bad repo only skips itself', async () => {
    const good = mkRepo(yml('p1', 'costLimitUsd: 500\n'))
    const broken = mkRepo('url: http://localhost:3000\nproject: p\nwat: 1\n')
    const untrusted = mkRepo(yml('p3', '', 'http://elsewhere.io'))
    const empty = mkRepo()
    const log: string[] = []
    const reg = createProjectRegistry({ config: cfg({ repos: [good, broken, untrusted, empty] }), spawner, log: { write: (c) => void log.push(c) } })
    const { projects, skipped } = await reg.resolveAll()
    assert.equal(projects.length, 1)
    assert.equal(projects[0]!.projectId, 'p1')
    assert.equal(projects[0]!.costLimitUsd, 20)
    assert.equal(skipped.length, 3)
    assert.ok(skipped.some((s) => s.repo === broken && s.reason.includes('wat') && s.reason.includes(`${broken}:.nooted/runner.yml`)))
    assert.ok(skipped.some((s) => s.repo === untrusted && /not in `origins`/.test(s.reason)))
    assert.ok(skipped.some((s) => s.repo === empty && /nothing configured/.test(s.reason)))
    assert.equal(reg.projectFor(A, 'p1')?.repo, good)
    assert.equal(reg.projectFor('http://localhost:3000/', 'p1')?.repo, good)
    assert.equal(reg.projectFor('http://elsewhere.io', 'p3'), undefined)
    // Skips are logged once per distinct reason.
    const n = log.length
    assert.equal(n, 3)
    await reg.resolveAll()
    assert.equal(log.length, n)
  })

  it('old-style entries resolve with the global url, dedupe against repos, git failure skips only that repo', async () => {
    const r1 = mkRepo()
    const gone = mkRepo()
    const reg = createProjectRegistry({
      config: cfg({ url: A, origins: [], repos: [r1], projects: [{ id: 'old', repo: r1, remote: 'origin' }, { id: 'old2', repo: gone, remote: 'origin' }] }),
      spawner,
    })
    rmSync(join(gone, '.git'), { recursive: true, force: true })
    const { projects, skipped } = await reg.resolveAll()
    assert.deepEqual(projects.map((p) => p.projectId), ['old'])
    assert.equal(skipped.length, 1)
    assert.equal(skipped[0]!.repo, gone)
  })

  it('repo file overrides the global entry for the same repo', async () => {
    const repo = mkRepo(yml('p1', 'model: fast\n'))
    const reg = createProjectRegistry({ config: cfg({ url: A, repos: [repo], projects: [{ id: 'g', name: 'Site', repo, remote: 'origin', model: 'slow', costLimitUsd: 4, protectedPaths: ['x/'] }] }), spawner })
    const { projects } = await reg.resolveAll()
    assert.equal(projects.length, 1)
    assert.deepEqual(projects[0], { origin: A, projectId: 'p1', name: 'Site', repo, model: 'fast', costLimitUsd: 4, protectedPaths: ['x/'], remote: 'origin' })
  })

  it('sees a settings edit merged after a fetch on the next resolveForRepo', async () => {
    const repo = mkRepo(yml('p1', 'costLimitUsd: 5\n'))
    const remoteUrl = g(repo, 'remote', 'get-url', 'origin')
    const reg = createProjectRegistry({ config: cfg({ repos: [repo] }), spawner })
    await reg.resolveAll()
    assert.equal(reg.projectFor(A, 'p1')?.costLimitUsd, 5)
    const other = join(repo, '..', 'other')
    execFileSync('git', ['clone', '-q', remoteUrl, other], { env: gitEnv, stdio: 'ignore' })
    writeFileSync(join(other, '.nooted/runner.yml'), yml('p1', 'costLimitUsd: 7\n'))
    g(other, 'commit', '-qam', 'raise')
    g(other, 'push', '-q', 'origin', 'main')
    g(repo, 'fetch', '-q', 'origin')
    const r = await reg.resolveForRepo(repo)
    assert.equal(r.ok && r.project.costLimitUsd, 7)
    assert.equal(reg.projectFor(A, 'p1')?.costLimitUsd, 7)
    // A now-broken committed file stops the project.
    writeFileSync(join(other, '.nooted/runner.yml'), 'bogus: 1\n')
    g(other, 'commit', '-qam', 'break')
    g(other, 'push', '-q', 'origin', 'main')
    g(repo, 'fetch', '-q', 'origin')
    const bad = await reg.resolveForRepo(repo)
    assert.equal(bad.ok, false)
    assert.equal(reg.projectFor(A, 'p1'), undefined)
  })
})

describe('project registry: repos listed by address', () => {
  const mkClones = (addresses: string[]) => {
    const reposDir = join(realpathSync(mkdtempSync(join(tmpdir(), 'runner-projects-'))), 'repos')
    roots.push(join(reposDir, '..'))
    const clones = createCloneManager({ reposDir, addresses, spawner, lock: createRepoLock(), env: gitEnv, log: { info() {}, warn() {} } })
    return { reposDir, clones }
  }
  const remoteOf = (repo: string) => `file://${g(repo, 'remote', 'get-url', 'origin')}`

  it('resolves to the clone, and reports a missing or failed clone as a skip naming the address', async () => {
    const address = remoteOf(mkRepo(yml('p1')))
    const missing = 'file:///nonexistent/gone.git'
    const { reposDir, clones } = mkClones([address, missing])
    const reg = createProjectRegistry({ config: cfg({ repos: [address, missing] }), spawner, clones })
    const before = await reg.resolveAll()
    assert.deepEqual(before.projects, [])
    assert.deepEqual(before.skipped.map((s) => s.reason), [`repo ${address}: not cloned yet`, `repo ${missing}: not cloned yet`])
    assert.ok(!existsSync(reposDir), 'resolving never clones')
    await clones.ensureAll()
    const { projects, skipped } = await reg.resolveAll()
    assert.deepEqual(projects.map((p) => p.repo), [clonePath(reposDir, address)])
    assert.equal(skipped[0]!.repo, clonePath(reposDir, missing))
    assert.match(skipped[0]!.reason, /^repo file:\/\/\/nonexistent\/gone\.git: .*(does not appear|not be found|does not exist)/s)

    // Removed from the config: a tracked request still resolves its clone by path.
    const removed = createProjectRegistry({ config: cfg({ repos: [] }), spawner })
    const r = await removed.resolveForRepo(clonePath(reposDir, address), 'p1')
    assert.ok(r.ok)
  })

  it('skips a second repo for the same project, naming both', async () => {
    const own = mkRepo(yml('p1'))
    const address = remoteOf(own)
    const { reposDir, clones } = mkClones([address])
    await clones.ensureAll()
    const reg = createProjectRegistry({ config: cfg({ repos: [own, address] }), spawner, clones })
    const { projects, skipped } = await reg.resolveAll()
    assert.deepEqual(projects.map((p) => p.repo), [own])
    assert.deepEqual(skipped, [{ repo: clonePath(reposDir, address), reason: `repo ${address}: project p1 on ${A} is already handled in ${own}` }])
    assert.equal(reg.projectFor(A, 'p1')?.repo, own)
  })
})
