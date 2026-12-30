import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { createCloneManager, createRepoLock, type RepoLock } from './clones.ts'
import { matchesProtected, type PushResult } from './git.ts'
import { createPreviewRunner } from './procs.ts'
import { createReleaser, type ReleaseDeps } from './release.ts'
import { createSpawner, type Spawner } from './spawn.ts'
import type { TrackedRequest } from './state.ts'
import { createWorktreeManager } from './worktree.ts'

function hasWt(): boolean {
  try {
    execFileSync('wt', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
const needWt = hasWt() ? false : 'wt is not on PATH'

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

function commitFile(cwd: string, file: string, content: string, msg = file) {
  mkdirSync(dirname(join(cwd, file)), { recursive: true })
  writeFileSync(join(cwd, file), content)
  g(cwd, 'add', '-A')
  g(cwd, 'commit', '-qm', msg)
}

function setup(opts: { files?: Record<string, string>; manifest?: { test?: string } | null; push?: ReleaseDeps['push']; protectedPaths?: string[]; managed?: boolean; lock?: RepoLock } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-rel-')))
  roots.push(root)
  const remote = join(root, 'remote.git')
  // A clone of the runner's own is any checkout directly under its repos folder.
  const reposDir = join(root, 'repos')
  const repo = opts.managed ? join(reposDir, 'shop') : join(root, 'repo')
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: gitEnv })
  execFileSync('git', ['clone', '-q', remote, repo], { env: gitEnv, stdio: 'ignore' })
  commitFile(repo, 'a.txt', 'a\n', 'init')
  g(repo, 'push', '-q', 'origin', 'main')
  g(repo, 'remote', 'set-head', 'origin', 'main')
  // The change branch in a worktree, committed (reviewed).
  const wt = join(root, 'wt')
  g(repo, 'worktree', 'add', '-q', '-b', 'nooted/abc', wt)
  for (const [f, c] of Object.entries(opts.files ?? { 'feature.txt': 'x\n' })) commitFile(wt, f, c)
  const reviewedSha = g(wt, 'rev-parse', 'HEAD')

  const calls: { cmd: string; args: string[] }[] = []
  const real = createSpawner({ killGraceMs: 200 })
  const spawner: Spawner = {
    start: real.start,
    run(cmd, args, o) {
      calls.push({ cmd, args })
      return real.run(cmd, args, o)
    },
  }
  const state = { status: 'approved', approved: true, turn: false }
  const sink = { write() {} }
  const project = { repo, remote: 'origin', costLimitUsd: 10, protectedPaths: opts.protectedPaths ?? [] }
  const request = {
    origin: 'https://nooted.test',
    settings: project,
    itemId: 'abc',
    projectId: 'p',
    branch: 'nooted/abc',
    worktreePath: wt,
    reviewedSha,
  } as TrackedRequest
  const lock = opts.lock ?? createRepoLock()
  const clones = createCloneManager({ reposDir, addresses: [], spawner, lock, env: gitEnv, log: { info() {}, warn() {} } })
  const release = createReleaser({
    spawner,
    lock,
    clones,
    worktrees: createWorktreeManager({ spawner, clones }),
    readStatus: async () => ({ status: state.status, approved: state.approved }),
    isAgentTurnRunning: () => state.turn,
    manifest: () => (opts.manifest === undefined ? null : opts.manifest === null ? null : ({ start: 'true', ready: { path: '/', timeoutSeconds: 1 }, ...opts.manifest })),
    isolationEnv: () => ({ NOOTED_SLOT: '0', NOOTED_PORT: '4900', NOOTED_ITEM: 'abc' }),
    previewRunner: createPreviewRunner({ spawner, log: { info() {}, warn() {}, error() {}, forRequest: () => sink } }),
    log: () => sink,
    pushRetryDelayMs: 0,
    sleep: async () => {},
    push: opts.push,
  })
  const remoteMain = () => g(remote, 'rev-parse', 'refs/heads/main')
  return { root, remote, repo, wt, request, state, release, calls, remoteMain, project, clones }
}

function advanceRemote(root: string, remote: string, file: string, content: string) {
  const other = join(root, `other-${Math.random().toString(36).slice(2)}`)
  execFileSync('git', ['clone', '-q', remote, other], { env: gitEnv, stdio: 'ignore' })
  commitFile(other, file, content)
  g(other, 'push', '-q', 'origin', 'main')
}

const noForce = (calls: { cmd: string; args: string[] }[]) => {
  for (const c of calls) {
    assert.ok(!c.args.some((a) => /^(-f|--force.*|\+.*)$/.test(a) && !(c.cmd === 'wt' && a === '-f')), `forced: ${c.cmd} ${c.args}`)
    if (c.cmd === 'wt' && c.args[0] === 'merge') assert.ok(c.args.includes('--no-hooks'))
  }
}

describe('release gates', () => {
  const cases: [string, (s: ReturnType<typeof setup>) => void, RegExp][] = [
    ['not approved', (s) => (s.state.status = 'review'), /not approved/],
    ['approved flag false', (s) => (s.state.approved = false), /not approved/],
    ['turn running', (s) => (s.state.turn = true), /turn is still running/],
    ['tip != reviewedSha', (s) => commitFile(s.wt, 'late.txt', 'l'), /reviewed commit/],
    ['dirty tree', (s) => writeFileSync(join(s.wt, 'dirty.txt'), 'd'), /uncommitted/],
    ['reviewedSha null', (s) => (s.request.reviewedSha = null), /No reviewed commit/],
  ]
  for (const [name, mutate, re] of cases) {
    it(`fails on ${name} and leaves the remote untouched`, async () => {
      const s = setup()
      const before = s.remoteMain()
      mutate(s)
      const out = await s.release(s.request, { dryRun: false })
      assert.equal(out.kind, 'gate_failed')
      assert.match(out.message, re)
      assert.equal(s.remoteMain(), before)
      assert.equal(g(s.repo, 'rev-parse', 'main'), before)
    })
  }
})

describe('protected files', () => {
  for (const f of ['.github/workflows/x.yml', '.nooted/preview.yml', '.nooted/runner.yml']) {
    it(`refuses ${f}`, async () => {
      const s = setup({ files: { [f]: 'x\n', 'ok.txt': 'ok' } })
      const before = s.remoteMain()
      const out = await s.release(s.request, { dryRun: false })
      assert.equal(out.kind, 'gate_failed')
      assert.match(out.message, new RegExp(f.replace(/[.]/g, '\\.')))
      assert.match(out.message, /outside the runner/)
      assert.equal(s.remoteMain(), before)
    })
  }
})

describe('protected files from settings', () => {
  it('extras add: docs/ is refused and the built-in workflows are still refused', async () => {
    const docs = setup({ protectedPaths: ['docs/'], files: { 'docs/guide.md': 'x\n' } })
    const out = await docs.release(docs.request, { dryRun: false })
    assert.equal(out.kind, 'gate_failed')
    assert.match(out.message, /docs\/guide\.md/)
    const wf = setup({ protectedPaths: ['docs/'], files: { '.github/workflows/ci.yml': 'x\n' } })
    const out2 = await wf.release(wf.request, { dryRun: false })
    assert.equal(out2.kind, 'gate_failed')
    assert.match(out2.message, /\.github\/workflows\/ci\.yml/)
  })

  it('without extras a docs change is not refused by protection', async () => {
    const s = setup({ files: { 'docs/guide.md': 'x\n' } })
    assert.equal((await s.release(s.request, { dryRun: true })).kind, 'dry_run')
  })

  it('an extra can never remove a built-in (the matcher has no negation or override)', () => {
    for (const extras of [[], ['docs/'], ['!.github/workflows/'], ['-.nooted/'], ['.nooted/runner.yml.allowed'], ['**']]) {
      for (const f of ['.nooted/runner.yml', '.nooted/preview.yml', 'NOOTED.md', '.config/wt.toml', '.claude/settings.json', '.github/workflows/ci.yml', '.gitignore']) {
        assert.deepEqual(matchesProtected([f], extras), [f], `${f} with extras ${JSON.stringify(extras)}`)
      }
    }
  })

  it('uses the request settings snapshot, not any live source', async () => {
    const s = setup({ files: { 'docs/guide.md': 'x\n' } })
    s.request.settings = { ...s.request.settings!, protectedPaths: ['docs/'] }
    assert.equal((await s.release(s.request, { dryRun: true })).kind, 'gate_failed')
    delete s.request.settings
    const out = await s.release(s.request, { dryRun: true })
    assert.equal(out.kind, 'needs_attention')
    assert.match(out.message, /no resolved project settings/)
  })
})

describe('test command', () => {
  it('failing test gives gate_failed with the output tail', async () => {
    const s = setup({ manifest: { test: 'echo boom-output; exit 3' } })
    const before = s.remoteMain()
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'gate_failed')
    assert.match(out.message, /boom-output/)
    assert.equal(s.remoteMain(), before)
  })
  it('passing test continues (dry run)', async () => {
    const s = setup({ manifest: { test: 'test "$NOOTED_ITEM" = abc' } })
    assert.equal((await s.release(s.request, { dryRun: true })).kind, 'dry_run')
  })
})

describe('dry run', () => {
  it('describes the merge and changes nothing', async () => {
    const s = setup()
    const before = s.remoteMain()
    const out = await s.release(s.request, { dryRun: true })
    assert.equal(out.kind, 'dry_run')
    assert.match(out.message, /feature\.txt/)
    assert.match(out.message, /1 commit/)
    assert.equal(s.remoteMain(), before)
    assert.equal(g(s.repo, 'rev-parse', 'main'), before)
    assert.ok(existsSync(s.wt))
    noForce(s.calls)
  })
  it('reports a conflict as needs_attention', async () => {
    const s = setup({ files: { 'a.txt': 'mine\n' } })
    advanceRemote(s.root, s.remote, 'a.txt', 'theirs\n')
    g(s.repo, 'pull', '-q', '--ff-only', 'origin', 'main')
    const out = await s.release(s.request, { dryRun: true })
    assert.equal(out.kind, 'needs_attention')
    assert.match(out.message, /a\.txt/)
  })
  it('refuses when local default is behind the remote', async () => {
    const s = setup()
    advanceRemote(s.root, s.remote, 'z.txt', 'z\n')
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'needs_attention')
    assert.match(out.message, /behind/)
  })
})

describe('release with wt', { skip: needWt }, () => {
  it('lands the commit on the remote default branch', async () => {
    const s = setup()
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'released', out.message)
    assert.equal(s.remoteMain(), (out as { commit: string }).commit)
    assert.equal(g(s.remote, 'show', 'main:feature.txt'), 'x')
    noForce(s.calls)
    assert.ok(s.calls.some((c) => c.cmd === 'wt' && c.args[0] === 'merge'))
  })

  it('conflict -> needs_attention, nothing pushed', async () => {
    const s = setup({ files: { 'a.txt': 'mine\n' } })
    advanceRemote(s.root, s.remote, 'a.txt', 'theirs\n')
    g(s.repo, 'pull', '-q', '--ff-only', 'origin', 'main')
    const theirs = s.remoteMain()
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'needs_attention')
    assert.match(out.message, /a\.txt/)
    assert.equal(s.remoteMain(), theirs)
  })

  it('rejected push is needs_attention and not retried', async () => {
    let pushes = 0
    const s = setup({
      push: async (): Promise<PushResult> => {
        pushes++
        return { ok: false, rejected: true, message: '! [rejected] main -> main (fetch first)' }
      },
    })
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'needs_attention')
    assert.match(out.message, /rejected the push/)
    assert.equal(pushes, 1)
  })

  it('real rejected push (remote advanced after merge) is not forced', async () => {
    // Advance the bare remote just before the push, using the injected push as the hook.
    const { push } = await import('./git.ts')
    let pushes = 0
    const s2 = setup({
      push: async (sp, o) => {
        pushes++
        if (pushes === 1) advanceRemote(s2.root, s2.remote, 'other.txt', 'o\n')
        return push(sp, o)
      },
    })
    const out = await s2.release(s2.request, { dryRun: false })
    assert.equal(out.kind, 'needs_attention')
    assert.equal(pushes, 1)
    assert.equal(g(s2.remote, 'ls-tree', '--name-only', 'main').includes('feature.txt'), false)
  })

  it('transient push failure then success', async () => {
    const { push } = await import('./git.ts')
    let n = 0
    const s = setup({
      push: async (sp, o) => (++n === 1 ? { ok: false, rejected: false, message: 'network down' } : push(sp, o)),
    })
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'released')
    assert.equal(n, 2)
    assert.equal(s.remoteMain(), (out as { commit: string }).commit)
  })

  it('transient twice -> push_pending, then resumePush retries only the push', async () => {
    const { push } = await import('./git.ts')
    let n = 0
    const s = setup({
      push: async (sp, o) => (++n <= 2 ? { ok: false, rejected: false, message: 'network down' } : push(sp, o)),
    })
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'push_pending')
    assert.equal(n, 2)
    const mergesBefore = s.calls.filter((c) => c.cmd === 'wt' && c.args[0] === 'merge').length
    const resumed = await s.release(s.request, { dryRun: false, resumePush: true })
    assert.equal(resumed.kind, 'released', resumed.message)
    assert.equal(s.calls.filter((c) => c.cmd === 'wt' && c.args[0] === 'merge').length, mergesBefore)
    assert.equal(s.remoteMain(), (resumed as { commit: string }).commit)
    noForce(s.calls)
  })
})

describe('release in a clone of the runner\'s own', { skip: needWt }, () => {
  const rejected = async (): Promise<PushResult> => ({ ok: false, rejected: true, message: '! [rejected] main -> main (fetch first)' })

  it('rejected push: keeps the merged commit, sets the clone back to the remote and names both', async () => {
    const { push } = await import('./git.ts')
    let merged = ''
    const s = setup({
      managed: true,
      push: async (sp, o) => {
        merged = g(s.repo, 'rev-parse', 'main')
        advanceRemote(s.root, s.remote, 'other.txt', 'o\n')
        return push(sp, o)
      },
    })
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'needs_attention')
    const ref = /refs\/nooted\/saved\/abc-\d+/.exec(out.message)?.[0]
    assert.ok(ref, out.message)
    assert.match(out.message, /rejected the push.*nothing was forced/)
    assert.match(out.message, /other requests are unaffected/)
    assert.ok(out.message.includes(merged.slice(0, 8)))
    assert.equal(g(s.repo, 'rev-parse', ref), merged)
    assert.equal(g(s.repo, 'rev-parse', 'main'), s.remoteMain())
    assert.equal(g(s.remote, 'ls-tree', '--name-only', 'main').includes('feature.txt'), false)
    noForce(s.calls.filter((c) => c.args[0] !== 'checkout'))
  })

  it('says so when the clone cannot be set back', async () => {
    const s = setup({
      managed: true,
      push: async () => {
        // A stale lock file makes the reset fail.
        writeFileSync(join(s.repo, '.git', 'index.lock'), '')
        return rejected()
      },
    })
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'needs_attention')
    assert.match(out.message, /rejected the push.*setting the runner's clone back failed.*cannot start/)
  })

  it('a network failure keeps the commit and stays push_pending', async () => {
    const s = setup({ managed: true, push: async () => ({ ok: false, rejected: false, message: 'network down' }) })
    const out = await s.release(s.request, { dryRun: false })
    assert.equal(out.kind, 'push_pending')
    assert.notEqual(g(s.repo, 'rev-parse', 'main'), s.remoteMain())
    assert.equal(g(s.repo, 'for-each-ref', 'refs/nooted/saved'), '')
  })

  describe('after a runner was killed during a release', () => {
    const marks = (s: ReturnType<typeof setup>) => g(s.repo, 'for-each-ref', 'refs/nooted/merging')
    /** The first push "kills" the runner: before or after it reached the remote. */
    const killed = async (when: 'before' | 'after') => {
      const { push } = await import('./git.ts')
      let n = 0
      const s = setup({
        managed: true,
        push: async (sp, o) => {
          if (++n > 1) return push(sp, o)
          if (when === 'after') await push(sp, o)
          throw new Error('killed')
        },
      })
      await s.release(s.request, { dryRun: false })
      assert.notEqual(marks(s), '')
      return { s, merged: g(s.repo, 'rev-parse', 'main') }
    }

    it('merged but not pushed: pushes that merge, also when the worktree is gone', async () => {
      const { s, merged } = await killed('before')
      assert.notEqual(s.remoteMain(), merged)
      rmSync(s.wt, { recursive: true, force: true })
      const out = await s.release(s.request, { dryRun: false })
      assert.equal(out.kind, 'released', out.message)
      assert.equal((out as { commit: string }).commit, merged)
      assert.equal(s.remoteMain(), merged)
      assert.equal(marks(s), '')
      noForce(s.calls)
    })

    it('already pushed: is released with its own commit, though others pushed since', async () => {
      const { s, merged } = await killed('after')
      advanceRemote(s.root, s.remote, 'other.txt', 'o\n')
      assert.deepEqual(await s.clones.updateLocked(s.repo), { ok: true })
      const out = await s.release(s.request, { dryRun: false })
      assert.equal(out.kind, 'released', out.message)
      assert.equal((out as { commit: string }).commit, merged)
      assert.equal(marks(s), '')
    })

    it('not merged yet: starts from the beginning, and never takes a push by someone else for its own merge', async () => {
      const s = setup({ managed: true })
      await s.clones.beginMerge({ path: s.repo, id: 'abc' })
      advanceRemote(s.root, s.remote, 'other.txt', 'o\n')
      await s.clones.updateLocked(s.repo)
      const out = await s.release(s.request, { dryRun: false })
      assert.equal(out.kind, 'released', out.message)
      const files = g(s.remote, 'ls-tree', '--name-only', 'main')
      assert.ok(files.includes('feature.txt') && files.includes('other.txt'))
      assert.equal(marks(s), '')
    })

    it('approval withdrawn meanwhile: nothing is pushed, the merge is kept aside and the clone is usable', async () => {
      const { s, merged } = await killed('before')
      const before = s.remoteMain()
      s.state.approved = false
      const out = await s.release(s.request, { dryRun: false })
      assert.equal(out.kind, 'gate_failed')
      assert.equal(s.remoteMain(), before)
      assert.equal(g(s.repo, 'rev-parse', 'main'), before)
      assert.equal(g(s.repo, 'for-each-ref', '--format=%(objectname)', 'refs/nooted/saved'), merged)
      assert.equal(marks(s), '')
    })
  })

  it('a checkout listed by path keeps its merged commit after a rejected push', async () => {
    const s = setup({ push: rejected })
    const out = await s.release(s.request, { dryRun: false })
    assert.match(out.message, /merged locally but not pushed/)
    assert.notEqual(g(s.repo, 'rev-parse', 'main'), s.remoteMain())
    assert.equal(g(s.repo, 'for-each-ref', 'refs/nooted'), '')
  })

  it('holds the lock to prepare and to merge and push, not while tests run', async () => {
    const lock = createRepoLock()
    const seen: string[] = []
    let hold = 0
    const s = setup({
      managed: true,
      manifest: { test: 'sleep 0.3' },
      lock: { ...lock, run: (repo, fn) => (seen.push(`hold ${++hold}`), lock.run(repo, fn)) },
      push: async (sp, o) => {
        seen.push(`push busy=${lock.busy(o.repo)}`)
        const { push } = await import('./git.ts')
        return push(sp, o)
      },
    })
    const done = s.release(s.request, { dryRun: false })
    for (let i = 0; i < 200 && !s.calls.some((c) => c.cmd === 'sh'); i++) await new Promise((r) => setTimeout(r, 5))
    assert.equal(lock.busy(s.repo), false)
    assert.equal((await done).kind, 'released')
    assert.deepEqual(seen, ['hold 1', 'hold 2', 'push busy=true'])
  })
})
