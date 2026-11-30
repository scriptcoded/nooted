import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { changedPaths, isClean, matchesProtected, mergeBase, push, saveWork, snapshotCommit, tip } from './git.ts'
import { createSpawner, type Spawner } from './spawn.ts'

const gitEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@t',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t',
}
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim()
const roots: string[] = []
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))
const spawner = createSpawner()

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-git-')))
  roots.push(root)
  const remote = join(root, 'remote.git')
  const repo = join(root, 'repo')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: gitEnv })
  execFileSync('git', ['clone', '-q', remote, repo], { env: gitEnv, stdio: 'ignore' })
  // Process env of the code under test needs an identity for commits.
  g(repo, 'config', 'user.name', 't')
  g(repo, 'config', 'user.email', 't@t')
  writeFileSync(join(repo, 'a.txt'), 'line one\nline two\nline three\nline four\n')
  g(repo, 'add', '-A')
  g(repo, 'commit', '-qm', 'init')
  g(repo, 'push', '-q', 'origin', 'main')
  return { root, remote, repo }
}

describe('git helpers', () => {
  it('snapshotCommit commits changes and is a no-op when clean', async () => {
    const { repo } = setup()
    const t0 = await tip(spawner, repo)
    assert.deepEqual(await snapshotCommit(spawner, { cwd: repo, message: 'noop' }), { sha: t0, committed: false })
    writeFileSync(join(repo, 'new.txt'), 'n')
    const r = await snapshotCommit(spawner, { cwd: repo, message: 'snap' })
    assert.equal(r.committed, true)
    assert.notEqual(r.sha, t0)
    assert.equal(r.sha, g(repo, 'rev-parse', 'HEAD'))
    assert.equal(g(repo, 'log', '-1', '--format=%s'), 'snap')
    assert.equal(await isClean(spawner, repo), true)
  })

  it('isClean: clean, modified, untracked', async () => {
    const { repo } = setup()
    assert.equal(await isClean(spawner, repo), true)
    writeFileSync(join(repo, 'a.txt'), 'changed')
    assert.equal(await isClean(spawner, repo), false)
    g(repo, 'checkout', 'a.txt')
    assert.equal(await isClean(spawner, repo), true)
    mkdirSync(join(repo, 'd'))
    writeFileSync(join(repo, 'd', 'u.txt'), 'u')
    assert.equal(await isClean(spawner, repo), false)
  })

  it('mergeBase and changedPaths including renames', async () => {
    const { repo } = setup()
    g(repo, 'checkout', '-qb', 'feature')
    renameSync(join(repo, 'a.txt'), join(repo, 'b.txt'))
    writeFileSync(join(repo, 'c.txt'), 'c')
    await snapshotCommit(spawner, { cwd: repo, message: 'feat' })
    const base = await mergeBase(spawner, repo, 'main')
    assert.equal(base, g(repo, 'rev-parse', 'main'))
    const paths = await changedPaths(spawner, repo, base, await tip(spawner, repo))
    assert.deepEqual(paths.sort(), ['a.txt', 'b.txt', 'c.txt'])
  })

  it('matchesProtected table', () => {
    const cases: Array<[string, boolean]> = [
      ['.nooted/preview.yml', true],
      ['.nooted/deep/x', true],
      ['.nooted-foo', false],
      ['.nooted', false],
      ['NOOTED.md', true],
      ['docs/NOOTED.md', false],
      ['.config/wt.toml', true],
      ['.config/other.toml', false],
      ['.claude/settings.json', true],
      ['.claude-x/a', false],
      ['.github/workflows/ci.yml', true],
      ['.github/workflows/nested/x.yml', true],
      ['.github/workflows-x/ci.yml', false],
      ['.github/CODEOWNERS', false],
      ['.gitignore', true],
      ['.gitattributes', true],
      ['.gitmodules', true],
      ['sub/.gitignore', false],
      ['src/gitignore.ts', false],
      ['src/index.ts', false],
    ]
    for (const [p, expected] of cases) {
      assert.deepEqual(matchesProtected([p]), expected ? [p] : [], p)
    }
    assert.deepEqual(matchesProtected(['src/a.ts', '.nooted/x', 'NOOTED.md']), ['.nooted/x', 'NOOTED.md'])
  })

  it('matchesProtected honours project extras', () => {
    const extra = ['secrets/', 'infra/**/*.tf', 'Dockerfile']
    assert.deepEqual(
      matchesProtected(['secrets/a', 'secrets-x/a', 'infra/prod/main.tf', 'infra/main.tf', 'infra/x.txt', 'Dockerfile', 'src/Dockerfile'], extra),
      ['secrets/a', 'infra/prod/main.tf', 'infra/main.tf', 'Dockerfile'],
    )
  })

  it('push succeeds, then is rejected after the remote advances (never forced)', async () => {
    const { root, remote, repo } = setup()
    writeFileSync(join(repo, 'p.txt'), 'p')
    await snapshotCommit(spawner, { cwd: repo, message: 'p' })
    assert.deepEqual(await push(spawner, { repo, remote: 'origin', branch: 'main' }), { ok: true })
    assert.equal(g(remote, 'rev-parse', 'main'), g(repo, 'rev-parse', 'main'))

    const other = join(root, 'other')
    execFileSync('git', ['clone', '-q', remote, other], { env: gitEnv, stdio: 'ignore' })
    writeFileSync(join(other, 'o.txt'), 'o')
    g(other, 'add', '-A')
    g(other, 'commit', '-qm', 'o')
    g(other, 'push', '-q', 'origin', 'main')
    const remoteTip = g(remote, 'rev-parse', 'main')

    writeFileSync(join(repo, 'q.txt'), 'q')
    await snapshotCommit(spawner, { cwd: repo, message: 'q' })
    const r = await push(spawner, { repo, remote: 'origin', branch: 'main' })
    assert.equal(r.ok, false)
    assert.equal(!r.ok && r.rejected, true)
    assert.equal(g(remote, 'rev-parse', 'main'), remoteTip)
  })

  it('push to a missing remote fails without being classified as rejected', async () => {
    const { repo } = setup()
    const r = await push(spawner, { repo, remote: 'nowhere', branch: 'main' })
    assert.equal(r.ok, false)
    assert.equal(!r.ok && r.rejected, false)
  })

  it('push command line never contains force flags', async () => {
    const calls: string[][] = []
    const fake: Spawner = {
      async run(cmd, args) {
        calls.push([cmd, ...args])
        return { code: 0, stdout: '', stderr: '', signal: null, timedOut: false }
      },
      start() {
        throw new Error('unused')
      },
    }
    await push(fake, { repo: '/x', remote: 'origin', branch: 'main' })
    await push(fake, { repo: '/x', remote: 'origin', branch: '+main' })
    assert.equal(calls.length, 2)
    for (const c of calls) {
      assert.equal(c[0], 'git')
      assert.equal(c[1], 'push')
      for (const a of c) {
        assert.ok(!/^--force/.test(a) && a !== '-f' && !a.startsWith('+') && !a.includes(':+'), a)
      }
    }
  })
})

describe('saveWork', () => {
  function withWorktree() {
    const s = setup()
    const wt = join(s.root, 'wt')
    g(s.repo, 'worktree', 'add', '-q', '-b', 'nooted/abcd1234', wt)
    g(wt, 'config', 'user.name', 't')
    g(wt, 'config', 'user.email', 't@t')
    return { ...s, wt }
  }
  const opts = (s: { repo: string; wt: string }, extra = {}) => ({
    repo: s.repo,
    worktree: s.wt,
    branch: 'nooted/abcd1234',
    kind: 'dismissed' as const,
    id: 'abcd1234-eeee',
    now: () => 1_700_000_123_456,
    ...extra,
  })

  it('commits uncommitted work and points a hidden ref at it', async () => {
    const s = withWorktree()
    writeFileSync(join(s.wt, 'wip.txt'), 'half done')
    const r = await saveWork(spawner, opts(s))
    assert.equal(r.saved, true)
    if (!r.saved) return
    assert.equal(r.ref, 'refs/nooted/saved/abcd1234-1700000123')
    assert.equal(g(s.repo, 'rev-parse', r.ref), r.sha)
    assert.equal(g(s.repo, 'show', `${r.sha}:wip.txt`), 'half done')
    assert.equal(g(s.repo, 'log', '-1', '--format=%s', r.sha), 'Nooted request abcd1234: work in progress when the request was dismissed')
    assert.equal(g(s.repo, 'branch', '--list', 'nooted/saved*'), '')
  })

  it('saves a committed-only branch without a new commit', async () => {
    const s = withWorktree()
    writeFileSync(join(s.wt, 'c.txt'), 'c')
    g(s.wt, 'add', '-A')
    g(s.wt, 'commit', '-qm', 'work')
    const head = g(s.wt, 'rev-parse', 'HEAD')
    const r = await saveWork(spawner, opts(s, { kind: 'done' }))
    assert.deepEqual(r, { saved: true, ref: 'refs/nooted/saved/abcd1234-1700000123', sha: head })
  })

  it('saves nothing for a clean branch identical to the default', async () => {
    const s = withWorktree()
    assert.deepEqual(await saveWork(spawner, opts(s)), { saved: false })
    assert.equal(g(s.repo, 'for-each-ref', 'refs/nooted'), '')
  })

  it('the ref survives branch deletion and gc', async () => {
    const s = withWorktree()
    writeFileSync(join(s.wt, 'wip.txt'), 'keep me')
    const r = await saveWork(spawner, opts(s))
    assert.ok(r.saved)
    if (!r.saved) return
    g(s.repo, 'worktree', 'remove', '--force', s.wt)
    g(s.repo, 'branch', '-D', 'nooted/abcd1234')
    g(s.repo, 'reflog', 'expire', '--expire=now', '--all')
    g(s.repo, 'gc', '--prune=now', '-q')
    assert.equal(g(s.repo, 'show', `${r.ref}:wip.txt`), 'keep me')
    g(s.repo, 'branch', 'restored', r.ref)
    assert.equal(g(s.repo, 'rev-parse', 'restored'), r.sha)
  })

  it('saves a branch whose worktree directory is gone', async () => {
    const s = withWorktree()
    writeFileSync(join(s.wt, 'c.txt'), 'c')
    g(s.wt, 'add', '-A')
    g(s.wt, 'commit', '-qm', 'work')
    const head = g(s.wt, 'rev-parse', 'HEAD')
    rmSync(s.wt, { recursive: true, force: true })
    const r = await saveWork(spawner, opts(s))
    assert.deepEqual(r, { saved: true, ref: 'refs/nooted/saved/abcd1234-1700000123', sha: head })
  })

  it('nothing to save when neither worktree nor branch exists', async () => {
    const s = withWorktree()
    g(s.repo, 'worktree', 'remove', '--force', s.wt)
    g(s.repo, 'branch', '-D', 'nooted/abcd1234')
    assert.deepEqual(await saveWork(spawner, opts(s)), { saved: false })
  })

  it('surfaces git failures as a throw', async () => {
    const s = withWorktree()
    writeFileSync(join(s.wt, 'wip.txt'), 'x')
    await assert.rejects(saveWork(spawner, opts(s, { defaultBranch: 'no-such-branch' })), /merge-base failed/)
    await assert.rejects(saveWork(spawner, opts({ repo: join(s.root, 'missing'), wt: s.wt })))
  })
})
