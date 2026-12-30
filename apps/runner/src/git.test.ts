import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import {
  abortMerge,
  bringIn,
  changedPaths,
  isApprovedTip,
  isClean,
  matchesProtected,
  mergeBase,
  mergeInProgress,
  push,
  restoreBranch,
  saveWork,
  snapshotCommit,
  tip,
  unresolvedPaths,
} from './git.ts'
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

/** `repo` with a reviewed commit on branch `change` (checked out in `wt`), and `main` to move. */
function branched(files: Record<string, string> = { 'feature.txt': 'x\n' }) {
  const s = setup()
  const wt = join(s.root, 'wt')
  g(s.repo, 'worktree', 'add', '-q', '-b', 'change', wt)
  const commit = (cwd: string, set: Record<string, string>) => {
    for (const [f, c] of Object.entries(set)) writeFileSync(join(cwd, f), c)
    g(cwd, 'add', '-A')
    g(cwd, 'commit', '-qm', Object.keys(set).join(' '))
    return g(cwd, 'rev-parse', 'HEAD')
  }
  const reviewed = commit(wt, files)
  const onMain = (set: Record<string, string>) => commit(s.repo, set)
  const bring = (more: Partial<Parameters<typeof bringIn>[1]> = {}) => bringIn(spawner, { cwd: wt, ref: 'main', message: 'Merge main', ...more })
  const approved = async () => isApprovedTip(spawner, wt, { tip: g(wt, 'rev-parse', 'HEAD'), reviewed, main: g(s.repo, 'rev-parse', 'main') })
  return { ...s, wt, reviewed, commit, onMain, bring, approved }
}
const lines = (first: string, last = 'line four') => `${first}\nline two\nline three\n${last}\n`

describe('bringIn', () => {
  it('reports nothing new and touches nothing', async () => {
    const s = branched()
    writeFileSync(join(s.wt, 'left.txt'), 'l')
    assert.deepEqual(await s.bring({ leftovers: 'left', noFastForward: true }), { kind: 'none' })
    assert.equal(g(s.wt, 'rev-parse', 'HEAD'), s.reviewed)
    assert.equal(await isClean(spawner, s.wt), false, 'leftovers are only committed when something comes in')
  })

  it('merges with the commit count and the files both sides changed', async () => {
    const s = branched({ 'a.txt': lines('mine') })
    s.onMain({ 'a.txt': lines('line one', 'theirs') })
    s.onMain({ 'other.txt': 'o' })
    assert.deepEqual(await s.bring(), { kind: 'merged', commits: 2, shared: ['a.txt'] })
    assert.equal(readFileSync(join(s.wt, 'a.txt'), 'utf8'), lines('mine', 'theirs'))
    assert.equal(g(s.wt, 'rev-parse', 'HEAD^1'), s.reviewed)
    assert.equal(g(s.wt, 'log', '-1', '--format=%s'), 'Merge main')
  })

  it('commits uncommitted work before merging', async () => {
    const s = branched()
    s.onMain({ 'other.txt': 'o' })
    writeFileSync(join(s.wt, 'left.txt'), 'l')
    assert.equal((await s.bring({ leftovers: 'left over' })).kind, 'merged')
    assert.equal(g(s.wt, 'log', '-1', '--format=%s', 'HEAD^1'), 'left over')
    assert.equal(await isClean(spawner, s.wt), true)
  })

  it('checks for a conflict without touching the worktree, or leaves the merge open', async () => {
    const s = branched({ 'a.txt': lines('mine') })
    s.onMain({ 'a.txt': lines('theirs') })
    const expected: string[][] = []
    assert.deepEqual(await s.bring({ before: (p) => expected.push(p) }), { kind: 'conflict', paths: ['a.txt'] })
    assert.equal(expected.length, 0, 'nothing was about to be merged')
    assert.equal(g(s.wt, 'rev-parse', 'HEAD'), s.reviewed)
    assert.equal(await isClean(spawner, s.wt), true)
    assert.equal(await mergeInProgress(spawner, s.wt), false)

    assert.deepEqual(await s.bring({ leaveConflict: true, before: (p) => expected.push(p) }), { kind: 'conflict', paths: ['a.txt'] })
    assert.deepEqual(expected, [['a.txt']])
    assert.equal(await mergeInProgress(spawner, s.wt), true)
    assert.deepEqual(unresolvedPaths(s.wt, ['a.txt', 'gone.txt']), ['a.txt'])
    await abortMerge(spawner, s.wt)
    assert.equal(await isClean(spawner, s.wt), true)
  })

  it('a merge that cannot be committed is an error, not a conflict, and leaves nothing open', async () => {
    const s = branched()
    s.onMain({ 'other.txt': 'o' })
    g(s.repo, 'config', 'commit.gpgsign', 'true')
    g(s.repo, 'config', 'gpg.program', 'false')
    await assert.rejects(s.bring(), /git merge failed/)
    assert.equal(await mergeInProgress(spawner, s.wt), false)
    assert.equal(await isClean(spawner, s.wt), true)
  })

  it('runs no hook', async () => {
    const s = branched()
    s.onMain({ 'other.txt': 'o' })
    const hooks = join(s.root, 'hooks')
    mkdirSync(hooks)
    const ran = join(s.root, 'ran')
    for (const name of ['pre-merge-commit', 'prepare-commit-msg', 'commit-msg', 'post-merge', 'post-commit']) {
      writeFileSync(join(hooks, name), `#!/bin/sh\necho ${name} >> '${ran}'\n`)
      chmodSync(join(hooks, name), 0o755)
    }
    g(s.repo, 'config', 'core.hooksPath', hooks)
    assert.equal((await s.bring()).kind, 'merged')
    assert.equal(existsSync(ran), false, existsSync(ran) ? readFileSync(ran, 'utf8') : '')
  })

  it('does not use a recorded rerere resolution', async () => {
    const s = branched({ 'a.txt': lines('mine') })
    s.onMain({ 'a.txt': lines('theirs') })
    g(s.repo, 'config', 'rerere.enabled', 'true')
    g(s.repo, 'config', 'rerere.autoUpdate', 'true')
    // Record a resolution the way a person would, then undo the merge.
    assert.throws(() => execFileSync('git', ['merge', 'main'], { cwd: s.wt, env: gitEnv, stdio: 'ignore' }))
    writeFileSync(join(s.wt, 'a.txt'), lines('remembered'))
    g(s.wt, 'commit', '-qam', 'resolved by hand')
    g(s.wt, 'reset', '-q', '--hard', s.reviewed)
    assert.equal((await s.bring({ leaveConflict: true })).kind, 'conflict')
    assert.deepEqual(unresolvedPaths(s.wt, ['a.txt']), ['a.txt'])
  })

  it('merges the same way whatever strategy the config asks for', async () => {
    const s = branched({ 'a.txt': lines('mine') })
    g(s.repo, 'config', 'pull.twohead', 'resolve')
    g(s.repo, 'mv', 'a.txt', 'z.txt')
    s.onMain({ 'other.txt': 'o' })
    assert.equal((await s.bring()).kind, 'merged')
    assert.equal(await s.approved(), true)
  })
})

describe('snapshotCommit with an open merge', () => {
  it('commits it, also when the resolution equals HEAD', async () => {
    const s = branched({ 'a.txt': lines('mine') })
    const main = s.onMain({ 'a.txt': lines('theirs') })
    await s.bring({ leaveConflict: true })
    writeFileSync(join(s.wt, 'a.txt'), lines('mine'))
    const r = await snapshotCommit(spawner, { cwd: s.wt, message: 'resolved' })
    assert.equal(r.committed, true)
    assert.equal(g(s.wt, 'rev-parse', 'HEAD^2'), main)
    assert.equal(await mergeInProgress(spawner, s.wt), false)
  })
})

describe('isApprovedTip', () => {
  it('accepts the reviewed commit, and one and two clean merges of main on it', async () => {
    const s = branched({ 'a.txt': lines('mine') })
    assert.equal(await s.approved(), true)
    s.onMain({ 'a.txt': lines('line one', 'theirs') })
    await s.bring()
    assert.equal(await s.approved(), true)
    s.onMain({ 'other.txt': 'o' })
    await s.bring()
    assert.equal(await s.approved(), true)
    // Main moving further does not change what was merged.
    s.onMain({ 'later.txt': 'l' })
    assert.equal(await s.approved(), true)
  })

  it('accepts clean merges across renames, on either side, and an attribute that main removes', async () => {
    const theirs = branched({ 'a.txt': lines('mine') })
    g(theirs.repo, 'mv', 'a.txt', 'z.txt')
    g(theirs.repo, 'commit', '-qm', 'rename')
    await theirs.bring()
    assert.equal(await theirs.approved(), true)

    const ours = branched()
    g(ours.wt, 'mv', 'a.txt', 'z.txt')
    g(ours.wt, 'commit', '-qm', 'rename')
    ours.onMain({ 'a.txt': lines('line one', 'theirs') })
    await ours.bring()
    const tipNow = g(ours.wt, 'rev-parse', 'HEAD')
    const main = g(ours.repo, 'rev-parse', 'main')
    assert.equal(await isApprovedTip(spawner, ours.wt, { tip: tipNow, reviewed: g(ours.wt, 'rev-parse', 'HEAD^1'), main }), true)

    const attrs = setup()
    const write = (cwd: string, f: string, c: string) => {
      writeFileSync(join(cwd, f), c)
      g(cwd, 'add', '-A')
      g(cwd, 'commit', '-qm', f)
    }
    write(attrs.repo, '.gitattributes', 'a.txt merge=union\n')
    const wt = join(attrs.root, 'wt')
    g(attrs.repo, 'worktree', 'add', '-q', '-b', 'change', wt)
    write(wt, 'a.txt', lines('mine'))
    const reviewed = g(wt, 'rev-parse', 'HEAD')
    g(attrs.repo, 'rm', '-q', '.gitattributes')
    write(attrs.repo, 'a.txt', lines('theirs'))
    assert.equal((await bringIn(spawner, { cwd: wt, ref: 'main', message: 'm' })).kind, 'merged')
    assert.equal(await isApprovedTip(spawner, wt, { tip: g(wt, 'rev-parse', 'HEAD'), reviewed, main: g(attrs.repo, 'rev-parse', 'main') }), true)
  })

  it('refuses a normal commit on top, also below a merge', async () => {
    const s = branched()
    s.commit(s.wt, { 'late.txt': 'l' })
    assert.equal(await s.approved(), false)
    s.onMain({ 'other.txt': 'o' })
    await s.bring()
    assert.equal(await s.approved(), false)
  })

  it('refuses a merge with an edit added', async () => {
    const s = branched()
    s.onMain({ 'other.txt': 'o' })
    await s.bring()
    writeFileSync(join(s.wt, 'sneaked.txt'), 's')
    g(s.wt, 'add', '-A')
    g(s.wt, 'commit', '-q', '--amend', '--no-edit')
    assert.equal(await s.approved(), false)
  })

  it('refuses a merge that dropped what main did', async () => {
    const s = branched()
    s.onMain({ 'other.txt': 'o' })
    g(s.wt, 'merge', '-q', '-s', 'ours', '--no-edit', 'main')
    assert.equal(await s.approved(), false)
  })

  it('refuses a resolved conflict', async () => {
    const s = branched({ 'a.txt': lines('mine') })
    s.onMain({ 'a.txt': lines('theirs') })
    await s.bring({ leaveConflict: true })
    writeFileSync(join(s.wt, 'a.txt'), lines('both'))
    await snapshotCommit(spawner, { cwd: s.wt, message: 'resolved' })
    assert.equal(await s.approved(), false)
  })

  it('refuses a merge of something that is not on main', async () => {
    const s = branched()
    g(s.repo, 'checkout', '-qb', 'side')
    s.commit(s.repo, { 'side.txt': 's' })
    g(s.repo, 'checkout', '-q', 'main')
    g(s.wt, 'merge', '-q', '--no-edit', 'side')
    assert.equal(await s.approved(), false)
  })
})

describe('restoreBranch', () => {
  const squash = (s: ReturnType<typeof branched>) => {
    s.commit(s.wt, { 'second.txt': '2' })
    const before = g(s.wt, 'rev-parse', 'HEAD')
    g(s.wt, 'reset', '-q', '--soft', 'main')
    return before
  }

  it('puts a squashed or half-squashed branch back', async () => {
    const s = branched()
    const before = squash(s)
    assert.equal(await restoreBranch(spawner, { cwd: s.wt, sha: before }), true)
    assert.equal(g(s.wt, 'rev-parse', 'HEAD'), before)
    g(s.wt, 'reset', '-q', '--soft', 'main')
    g(s.wt, 'commit', '-qm', 'squashed')
    assert.equal(await restoreBranch(spawner, { cwd: s.wt, sha: before }), true)
    assert.equal(g(s.wt, 'rev-parse', 'HEAD'), before)
  })

  it('never over uncommitted work', async () => {
    const s = branched()
    const before = squash(s)
    g(s.wt, 'commit', '-qm', 'squashed')
    const squashed = g(s.wt, 'rev-parse', 'HEAD')
    for (const file of ['feature.txt', 'untracked.txt']) {
      writeFileSync(join(s.wt, file), 'unsaved')
      assert.equal(await restoreBranch(spawner, { cwd: s.wt, sha: before }), false)
      assert.equal(g(s.wt, 'rev-parse', 'HEAD'), squashed)
      assert.equal(readFileSync(join(s.wt, file), 'utf8'), 'unsaved')
      g(s.wt, 'checkout', '-q', '.')
      rmSync(join(s.wt, 'untracked.txt'), { force: true })
    }
  })
})
