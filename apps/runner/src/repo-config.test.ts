import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { loadRepoSettings, parseRepoSettings, RepoConfigError } from './repo-config.ts'
import { createSpawner } from './spawn.ts'

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim()
const roots: string[] = []
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))
const spawner = createSpawner()

const VALID = 'url: http://Localhost:3000/\nproject: p1\ncostLimitUsd: 5\nprotectedPaths:\n  - docs/\n'

function setup(file?: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-repocfg-')))
  roots.push(root)
  const remote = join(root, 'remote.git')
  const repo = join(root, 'repo')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: gitEnv })
  execFileSync('git', ['clone', '-q', remote, repo], { env: gitEnv, stdio: 'ignore' })
  g(repo, 'config', 'user.name', 't')
  g(repo, 'config', 'user.email', 't@t')
  writeFileSync(join(repo, 'a.txt'), 'x')
  if (file !== undefined) {
    mkdirSync(join(repo, '.nooted'))
    writeFileSync(join(repo, '.nooted/runner.yml'), file)
  }
  g(repo, 'add', '-A')
  g(repo, 'commit', '-qm', 'init')
  g(repo, 'push', '-q', 'origin', 'main')
  return { root, remote, repo }
}
const load = (repo: string, remote = 'origin') => loadRepoSettings({ spawner, repo, remote })

describe('loadRepoSettings', () => {
  it('reads a valid committed file and normalizes the url', async () => {
    const { repo } = setup(VALID)
    assert.deepEqual(await load(repo), { url: 'http://localhost:3000', project: 'p1', costLimitUsd: 5, protectedPaths: ['docs/'] })
  })

  it('names the file and key for an unknown key', async () => {
    const { repo } = setup('url: http://x.io\nproject: p\nbogus: 1\n')
    await assert.rejects(load(repo), (e: Error) => e instanceof RepoConfigError && e.message.includes(`${repo}:.nooted/runner.yml`) && e.message.includes('bogus'))
  })

  it('names the file and key for a wrong type', async () => {
    const { repo } = setup('url: http://x.io\nproject: p\ncostLimitUsd: lots\n')
    await assert.rejects(load(repo), (e: Error) => e instanceof RepoConfigError && e.message.includes(`${repo}:.nooted/runner.yml`) && e.message.includes('costLimitUsd'))
  })

  it('rejects an invalid url and invalid YAML', async () => {
    const a = setup('url: ftp://x.io\nproject: p\n')
    await assert.rejects(load(a.repo), (e: Error) => e instanceof RepoConfigError && e.message.includes('url'))
    const b = setup('url: [\n')
    await assert.rejects(load(b.repo), RepoConfigError)
  })

  it('returns null when the file is absent', async () => {
    const { repo } = setup()
    assert.equal(await load(repo), null)
  })

  it('throws a clear error on git failure (not a repo)', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-repocfg-')))
    roots.push(root)
    await assert.rejects(load(root), (e: Error) => !(e instanceof RepoConfigError) && e.message.includes(root))
  })

  it('ignores uncommitted edits in the checkout', async () => {
    const { repo } = setup(VALID)
    writeFileSync(join(repo, '.nooted/runner.yml'), VALID.replace('costLimitUsd: 5', 'costLimitUsd: 500'))
    assert.equal((await load(repo))?.costLimitUsd, 5)
    rmSync(join(repo, '.nooted/runner.yml'))
    assert.equal((await load(repo))?.costLimitUsd, 5)
  })

  it('picks up a committed change on the remote-tracking branch after fetch', async () => {
    const { root, repo } = setup(VALID)
    const other = join(root, 'other')
    execFileSync('git', ['clone', '-q', join(root, 'remote.git'), other], { env: gitEnv, stdio: 'ignore' })
    writeFileSync(join(other, '.nooted/runner.yml'), VALID.replace('costLimitUsd: 5', 'costLimitUsd: 7'))
    g(other, 'commit', '-qam', 'change')
    g(other, 'push', '-q', 'origin', 'main')
    assert.equal((await load(repo))?.costLimitUsd, 5) // not fetched yet: loader never fetches
    g(repo, 'fetch', '-q', 'origin')
    assert.equal((await load(repo))?.costLimitUsd, 7) // local main is behind, remote-tracking wins
  })

  it('falls back to the local default branch without a remote-tracking ref', async () => {
    const { repo } = setup(VALID)
    assert.equal((await load(repo, 'upstream'))?.project, 'p1')
  })

  it('ignores a copy in another worktree dir (API takes the main repo path)', async () => {
    const { root, repo } = setup(VALID)
    g(repo, 'worktree', 'add', '-q', '-b', 'wt', join(root, 'wt'))
    writeFileSync(join(root, 'wt/.nooted/runner.yml'), VALID.replace('costLimitUsd: 5', 'costLimitUsd: 99'))
    assert.equal((await load(repo))?.costLimitUsd, 5)
  })
})

describe('deploy settings', () => {
  const parse = (deploy: string) => parseRepoSettings(`url: https://x.io\nproject: p\ndeploy:\n${deploy.replace(/^/gm, '  ')}\n`).deploy
  const rejects = (deploy: string, key: RegExp) => assert.throws(() => parse(deploy), (e: Error) => e instanceof RepoConfigError && key.test(e.message))
  const DEV = 'https://dev.x.io/version'
  const PROD = 'https://x.io/version?a=1'

  it('takes a release model with its URLs, as written', () => {
    assert.deepEqual(parse(`release: github_release\ndev: ${DEV}\nproduction: ${PROD}`), { release: 'github_release', dev: DEV, production: PROD })
    assert.deepEqual(parse(`release: github_release\ndev: ${DEV}`), { release: 'github_release', dev: DEV })
    assert.deepEqual(parse(`release: push_to_main\nproduction: ${PROD}`), { release: 'push_to_main', production: PROD })
    assert.equal(parseRepoSettings('url: https://x.io\nproject: p\n').deploy, undefined)
  })

  it('wants https without a user or password, and names the key', () => {
    for (const url of ['http://x.io/version', 'https://me@x.io/version', 'https://me:pw@x.io/version', 'x.io/version']) {
      rejects(`release: github_release\ndev: ${url}`, /deploy\.dev: must be an https URL/)
    }
    rejects('release: push_to_main\nproduction: http://x.io', /deploy\.production/)
  })

  it('requires a release model and the URLs that fit it', () => {
    rejects(`dev: ${DEV}`, /deploy\.release/)
    rejects(`release: weekly\ndev: ${DEV}`, /deploy\.release/)
    rejects('release: github_release', /deploy: needs a dev or a production URL/)
    rejects(`release: push_to_main\ndev: ${DEV}`, /deploy\.dev: only a github_release[\s\S]*deploy\.production: is required/)
    rejects(`release: push_to_main\ndev: ${DEV}\nproduction: ${PROD}`, /deploy\.dev/)
    rejects(`release: github_release\ndev: ${DEV}\nstaging: ${DEV}`, /staging/)
  })
})
