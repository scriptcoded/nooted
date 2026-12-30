import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCloneManager, createRepoLock } from './clones.ts'
import { createSpawner } from './spawn.ts'
import { branchFor, createWorktreeManager } from './worktree.ts'

function hasWt(): boolean {
  try {
    execFileSync('wt', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const skip = hasWt() ? false : 'wt is not on PATH'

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

/** A bare remote plus a clone with one commit on main, pushed. */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-wt-')))
  roots.push(root)
  const remote = join(root, 'remote.git')
  const repo = join(root, 'repo')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: gitEnv })
  execFileSync('git', ['clone', '-q', remote, repo], { env: gitEnv, stdio: 'ignore' })
  writeFileSync(join(repo, 'a.txt'), 'a\n')
  g(repo, 'add', '-A')
  g(repo, 'commit', '-qm', 'init')
  g(repo, 'push', '-q', 'origin', 'main')
  g(repo, 'remote', 'set-head', 'origin', 'main')
  return { root, remote, repo }
}

/** Pushes a new commit to the remote from a second clone. */
function advanceRemote(root: string, remote: string, file: string, content: string) {
  const other = join(root, `other-${Math.random().toString(36).slice(2)}`)
  execFileSync('git', ['clone', '-q', remote, other], { env: gitEnv, stdio: 'ignore' })
  writeFileSync(join(other, file), content)
  g(other, 'add', '-A')
  g(other, 'commit', '-qm', `remote ${file}`)
  g(other, 'push', '-q', 'origin', 'main')
}

const wm = () => createWorktreeManager({ spawner: createSpawner() })

describe('branchFor', () => {
  it('uses the first 8 sanitized chars', () => {
    assert.equal(branchFor('AbCd1234-5678'), 'nooted/abcd1234')
    assert.equal(branchFor('a/b c'), 'nooted/a-b-c')
    assert.equal(branchFor(''), 'nooted/item')
  })
})

describe('worktree manager (real wt)', { skip }, () => {
  it('creates a worktree on a new branch and removes it', async () => {
    const { repo } = setup()
    const m = wm()
    const { path } = await m.create({ repo, branch: 'nooted/abc12345' })
    assert.ok(existsSync(join(path, 'a.txt')))
    assert.equal(g(path, 'branch', '--show-current'), 'nooted/abc12345')
    const list = JSON.parse(execFileSync('wt', ['list', '--format', 'json'], { cwd: repo, env: gitEnv, encoding: 'utf8' }))
    assert.ok(list.items.some((i: { branch: string; worktree: { path: string } }) => i.branch === 'nooted/abc12345' && i.worktree.path === path))
    await assert.rejects(m.create({ repo, branch: 'nooted/abc12345' }))
    assert.equal(await m.uniqueBranch({ repo, branch: 'nooted/abc12345' }), 'nooted/abc12345-2')
    await m.remove({ repo, branch: 'nooted/abc12345', force: false })
    assert.ok(!existsSync(path))
    assert.equal(g(repo, 'branch', '--list', 'nooted/abc12345'), '')
    await m.remove({ repo, branch: 'nooted/abc12345', force: false }) // idempotent
  })

  it('refuses to remove a dirty worktree unless forced', async () => {
    const { repo } = setup()
    const m = wm()
    const { path } = await m.create({ repo, branch: 'nooted/dirty' })
    writeFileSync(join(path, 'z.txt'), 'z')
    await assert.rejects(m.remove({ repo, branch: 'nooted/dirty', force: false }), /uncommitted/)
    await m.remove({ repo, branch: 'nooted/dirty', force: true })
    assert.ok(!existsSync(path))
  })

  it('prepareRepo: ok, behind, ahead', async () => {
    const { root, remote, repo } = setup()
    const m = wm()
    assert.deepEqual(await m.prepareRepo({ repo, remote: 'origin' }), { ok: true, defaultBranch: 'main' })
    advanceRemote(root, remote, 'r1.txt', '1')
    advanceRemote(root, remote, 'r2.txt', '2')
    const behind = await m.prepareRepo({ repo, remote: 'origin' })
    assert.equal(behind.ok, false)
    assert.match(!behind.ok ? behind.reason : '', /local main is 2 commits behind origin\/main; update it first/)
    g(repo, 'pull', '-q', '--ff-only')
    writeFileSync(join(repo, 'l.txt'), 'l')
    g(repo, 'add', '-A')
    g(repo, 'commit', '-qm', 'local')
    const ahead = await m.prepareRepo({ repo, remote: 'origin' })
    assert.match(!ahead.ok ? ahead.reason : '', /1 commit ahead of origin\/main/)
    advanceRemote(root, remote, 'r3.txt', '3')
    const diverged = await m.prepareRepo({ repo, remote: 'origin' })
    assert.match(!diverged.ok ? diverged.reason : '', /diverged/)
  })

  it('prepareRepo fast-forwards a clone of the runner\'s own instead of refusing, but never drops local commits', async () => {
    const { root, remote, repo } = setup()
    const clones = createCloneManager({ reposDir: root, addresses: [], spawner: createSpawner(), lock: createRepoLock(), env: gitEnv, log: { info() {}, warn() {} } })
    const m = createWorktreeManager({ spawner: createSpawner(), clones })
    advanceRemote(root, remote, 'r1.txt', '1')
    assert.deepEqual(await m.prepareRepo({ repo, remote: 'origin' }), { ok: true, defaultBranch: 'main' })
    assert.ok(existsSync(join(repo, 'r1.txt')))
    writeFileSync(join(repo, 'l.txt'), 'l')
    g(repo, 'add', '-A')
    g(repo, 'commit', '-qm', 'local')
    const ahead = await m.prepareRepo({ repo, remote: 'origin' })
    assert.match(!ahead.ok ? ahead.reason : '', /1 commit ahead of origin\/main/)
    rmSync(remote, { recursive: true })
    const gone = await m.prepareRepo({ repo, remote: 'origin' })
    assert.match(!gone.ok ? gone.reason : '', /git fetch failed/)
  })

  it('prepareRepo falls back when the remote HEAD is not recorded', async () => {
    const { remote, repo } = setup()
    g(repo, 'remote', 'set-head', 'origin', '-d')
    assert.deepEqual(await wm().prepareRepo({ repo, remote: 'origin' }), { ok: true, defaultBranch: 'main' })
    void remote
  })

  it('merges: default branch advances locally, worktree and branch kept, nothing pushed', async () => {
    const { remote, repo } = setup()
    const m = wm()
    const { path } = await m.create({ repo, branch: 'nooted/m1' })
    writeFileSync(join(path, 'one.txt'), '1')
    g(path, 'add', '-A')
    g(path, 'commit', '-qm', 'one')
    writeFileSync(join(path, 'two.txt'), '2') // uncommitted: wt squashes it in
    const before = g(repo, 'rev-parse', 'main')
    const dry = await m.merge({ worktreePath: path, defaultBranch: 'main', dryRun: true })
    assert.deepEqual(dry, { ok: true, merged: false, dryRun: true, commit: before })
    const res = await m.merge({ worktreePath: path, defaultBranch: 'main' })
    assert.equal(res.ok, true)
    const after = g(repo, 'rev-parse', 'main')
    assert.notEqual(after, before)
    assert.equal(res.ok && res.commit, after)
    assert.equal(g(repo, 'show', 'main:one.txt'), '1')
    assert.equal(g(repo, 'show', 'main:two.txt'), '2')
    assert.equal(g(remote, 'rev-parse', 'main'), before)
    assert.equal(existsSync(path), true)
    assert.equal(g(repo, 'rev-parse', 'nooted/m1'), after)
    await m.remove({ repo, branch: 'nooted/m1', force: true })
    assert.equal(existsSync(path), false)
  })

  it('reports a rebase conflict as conflict and leaves the worktree clean', async () => {
    const { repo } = setup()
    const m = wm()
    const { path } = await m.create({ repo, branch: 'nooted/c1' })
    writeFileSync(join(path, 'a.txt'), 'X\n')
    g(path, 'commit', '-qam', 'x')
    writeFileSync(join(repo, 'a.txt'), 'Y\n')
    g(repo, 'commit', '-qam', 'y')
    const before = g(repo, 'rev-parse', 'main')
    const dry = await m.merge({ worktreePath: path, defaultBranch: 'main', dryRun: true })
    assert.equal(!dry.ok && dry.kind, 'conflict')
    const res = await m.merge({ worktreePath: path, defaultBranch: 'main' })
    assert.equal(res.ok, false)
    assert.ok(!res.ok && res.kind === 'conflict')
    assert.deepEqual(!res.ok && res.kind === 'conflict' && res.conflictedPaths, ['a.txt'])
    assert.equal(g(repo, 'rev-parse', 'main'), before)
    assert.equal(g(path, 'status', '--porcelain'), '')
    assert.equal(g(path, 'branch', '--show-current'), 'nooted/c1')
  })

  it('with the default branch already merged in, gives one new commit on top of it and keeps the worktree', async () => {
    const { repo } = setup()
    const m = wm()
    const { path } = await m.create({ repo, branch: 'nooted/up' })
    writeFileSync(join(path, 'one.txt'), '1')
    g(path, 'add', '-A')
    g(path, 'commit', '-qm', 'one')
    writeFileSync(join(repo, 'moved.txt'), 'm')
    g(repo, 'add', '-A')
    g(repo, 'commit', '-qm', 'moved')
    const moved = g(repo, 'rev-parse', 'main')
    g(path, 'merge', '-q', '--no-edit', 'main')
    const res = await m.merge({ worktreePath: path, defaultBranch: 'main' })
    assert.equal(res.ok, true)
    assert.equal(g(repo, 'rev-parse', 'main^'), moved)
    assert.equal(g(repo, 'rev-list', '--count', 'main'), '3')
    assert.equal(g(repo, 'show', 'main:one.txt'), '1')
    assert.equal(existsSync(path), true)
  })
})
