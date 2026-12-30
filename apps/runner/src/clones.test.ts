import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { clonePath, createCloneManager, createRepoLock, isGitAddress, parseGitAddress } from './clones.ts'
import { createSpawner } from './spawn.ts'
import type { Spawner } from './spawn.ts'

const roots: string[] = []
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })))

// No global or system config, so the machine's identity, hooks and defaults cannot leak in.
const bareEnv: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: '/nonexistent', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const env = { ...bareEnv, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function commit(repo: string, file: string): string {
  writeFileSync(join(repo, file), `${file}\n`)
  g(repo, 'add', '-A')
  g(repo, 'commit', '-qm', file)
  return g(repo, 'rev-parse', 'HEAD')
}

/** A bare remote with one commit, the "teammate's" checkout that pushes to it, and an empty reposDir. */
function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-clones-')))
  roots.push(root)
  const remote = join(root, 'remote.git')
  const mate = join(root, 'mate')
  g(root, 'init', '-q', '--bare', '-b', 'main', remote)
  g(root, 'clone', '-q', remote, mate)
  commit(mate, 'a.txt')
  g(mate, 'push', '-q', 'origin', 'main')
  const address = `file://${remote}`
  const reposDir = join(root, 'repos')
  const push = (file: string) => {
    const sha = commit(mate, file)
    g(mate, 'push', '-q', 'origin', 'main')
    return sha
  }
  return { root, remote, mate, address, reposDir, path: clonePath(reposDir, address), push }
}

type Deps = Partial<Parameters<typeof createCloneManager>[0]>

function manager(s: { reposDir: string; address: string }, deps: Deps = {}) {
  const warnings: string[] = []
  const calls: string[][] = []
  const real = createSpawner()
  const spawner: Spawner = deps.spawner ?? {
    ...real,
    run: (cmd, args, o) => {
      calls.push(args)
      return real.run(cmd, args, o)
    },
  }
  const lock = createRepoLock()
  const clock = { t: 1_000_000 }
  const m = createCloneManager({
    reposDir: s.reposDir,
    addresses: [s.address],
    lock,
    env,
    now: () => clock.t,
    log: { info: () => {}, warn: (w) => warnings.push(w) },
    ...deps,
    spawner,
  })
  return { m, lock, clock, warnings, calls }
}

const count = (calls: string[][], cmd: string) => calls.filter((a) => a[0] === cmd).length

describe('git addresses', () => {
  it('tells addresses from paths', () => {
    for (const a of ['https://h/x', 'git@h:x', 'ext::sh -c x', '-x', 'http://h/x']) assert.ok(isGitAddress(a), a)
    for (const p of ['/abs/path', '/abs/a@b', 'rel/path', 'repo']) assert.ok(!isGitAddress(p), p)
  })

  it('normalizes: host case, trailing slash and .git', () => {
    const key = (a: string) => parseGitAddress(a).key
    assert.equal(key('https://GitHub.com/Acme/shop.git/'), 'https://github.com/Acme/shop')
    assert.equal(key('git@GitHub.com:Acme/shop.git'), 'git@github.com:Acme/shop')
    assert.equal(parseGitAddress('ssh://git@h:22/a.git').address, 'ssh://git@h:22/a.git')
    const dir = clonePath('/r', 'https://github.com/acme/shop.git')
    assert.match(dir, /^\/r\/shop-[0-9a-f]{8}$/)
    assert.equal(clonePath('/r', 'https://GITHUB.com/acme/shop/'), dir)
    assert.notEqual(clonePath('/r', 'https://github.com/other/shop'), dir)
    assert.match(clonePath('/r', 'file:///x/..we%20ird'), /^\/r\/we-20ird-[0-9a-f]{8}$/)
  })
})

describe('repo lock', () => {
  it('runs one at a time per repo in order, and survives an error', async () => {
    const lock = createRepoLock()
    const seen: string[] = []
    const step = (name: string, fail = false) => async () => {
      seen.push(`start ${name}`)
      await new Promise((r) => setTimeout(r, 5))
      seen.push(`end ${name}`)
      if (fail) throw new Error(name)
      return name
    }
    const one = lock.run('/a', step('1', true))
    const two = lock.run('/a/', step('2'))
    const other = lock.run('/b', step('b'))
    assert.ok(lock.busy('/a'))
    await assert.rejects(one, /1/)
    assert.equal(await two, '2')
    await other
    assert.deepEqual(seen.filter((s) => !s.endsWith('b')), ['start 1', 'end 1', 'start 2', 'end 2'])
    assert.ok(seen.indexOf('start b') < seen.indexOf('end 1'))
    assert.ok(!lock.busy('/a'))
  })
})

describe('clone manager', () => {
  it('clones on first start, reuses afterwards, and checks access without changing the remote', async () => {
    const s = setup()
    const first = manager(s)
    assert.equal(first.m.problem(s.path), 'not cloned yet')
    assert.deepEqual(first.m.entries(), [{ address: s.address, path: s.path }])
    const said: string[] = []
    await first.m.ensureAll((l) => said.push(l))
    assert.deepEqual(said, [`Cloning ${s.address}…`])
    assert.equal(first.m.problem(s.path), null)
    assert.equal(readFileSync(join(s.path, 'a.txt'), 'utf8'), 'a.txt\n')
    assert.deepEqual(first.warnings, [])
    assert.equal(count(first.calls, 'push'), 1)
    assert.deepEqual(readdirSync(s.reposDir), [s.path.slice(s.reposDir.length + 1)])

    writeFileSync(join(s.path, 'untracked'), 'x')
    const second = manager(s)
    await second.m.ensureAll((l) => said.push(l))
    await second.m.ensureAll()
    assert.equal(said.length, 1)
    assert.ok(existsSync(join(s.path, 'untracked')))
    assert.equal(count(second.calls, 'clone'), 0)
    assert.equal(count(second.calls, 'push'), 1)
  })

  it('removes leftover temporary folders of an interrupted clone, and no others', async () => {
    const s = setup()
    mkdirSync(join(`${s.path}.tmp-123`, '.git'), { recursive: true })
    mkdirSync(join(s.reposDir, 'other-00000000.tmp-1'))
    const { m } = manager(s)
    assert.equal(m.problem(s.path), 'not cloned yet')
    await m.ensureAll()
    assert.ok(!existsSync(`${s.path}.tmp-123`))
    assert.ok(existsSync(join(s.reposDir, 'other-00000000.tmp-1')))
    assert.ok(existsSync(join(s.path, 'a.txt')))
  })

  it('reports a failing address once, retries when due, and leaves the others alone', async () => {
    const s = setup()
    const later = join(s.root, 'later.git')
    const missing = `file://${later}`
    const { m, clock, warnings, calls } = manager(s, { addresses: [missing, s.address] })
    const path = clonePath(s.reposDir, missing)
    await m.ensureAll()
    assert.equal(m.problem(s.path), null)
    assert.match(m.problem(path)!, /later\.git|does not appear/)
    assert.equal(warnings.length, 1)
    assert.ok(warnings[0]!.includes(missing))

    const clones = () => count(calls, 'clone')
    const before = clones()
    clock.t += 59_999
    m.refreshDue()
    await m.idle()
    assert.equal(clones(), before)
    clock.t += 1
    m.refreshDue()
    m.refreshDue()
    await m.idle()
    assert.equal(clones(), before + 1)
    assert.equal(warnings.length, 1)

    g(s.root, 'clone', '-q', '--bare', s.remote, later)
    clock.t += 60_000
    m.refreshDue()
    await m.idle()
    assert.equal(m.problem(path), null)
    assert.equal(count(calls, 'push'), 2)
  })

  it('fast-forwards when behind, and logs a failure again only after a success', async () => {
    const s = setup()
    const { m, clock, warnings } = manager(s)
    await m.ensureAll()
    const refresh = async () => {
      clock.t += 60_000
      m.refreshDue()
      await m.idle()
    }
    const sha = s.push('b.txt')
    await refresh()
    assert.equal(g(s.path, 'rev-parse', 'main'), sha)
    assert.ok(existsSync(join(s.path, 'b.txt')))

    const url = g(s.path, 'remote', 'get-url', 'origin')
    for (let round = 1; round <= 2; round++) {
      g(s.path, 'remote', 'set-url', 'origin', 'https://bob:hunter2@127.0.0.1:1/x.git')
      await refresh()
      await refresh()
      assert.equal(warnings.length, round)
      g(s.path, 'remote', 'set-url', 'origin', url)
      await refresh()
    }
    assert.ok(!warnings.join().includes('hunter2'))
  })

  it('does not repeat a warning that differs only in how long the attempt took', async () => {
    const s = setup()
    const real = createSpawner()
    let attempts = 0
    const spawner: Spawner = {
      ...real,
      run: async (cmd, args, o) => {
        const r = await real.run(cmd, args, o)
        if (!args.includes('fetch') || !existsSync(join(s.path, '.git'))) return r
        return { ...r, code: 128, stderr: `fatal: Failed to connect to host port 443 after ${attempts++} ms: Couldn't connect` }
      },
    }
    const { m, clock, warnings } = manager(s, { spawner })
    await m.ensureAll()
    for (let i = 0; i < 3; i++) {
      clock.t += 60_000
      m.refreshDue()
      await m.idle()
    }
    assert.ok(attempts >= 3)
    assert.equal(warnings.length, 1, warnings.join('\n'))
  })

  it('only fetches when ahead or diverged, so a pending merge survives', async () => {
    const s = setup()
    const { m, lock, warnings } = manager(s)
    await m.ensureAll()
    const pending = commit(s.path, 'pending.txt')
    const update = () => lock.run(s.path, () => m.updateLocked(s.path))
    assert.deepEqual(await update(), { ok: true })
    assert.equal(g(s.path, 'rev-parse', 'main'), pending)
    const theirs = s.push('theirs.txt')
    assert.deepEqual(await update(), { ok: true })
    assert.equal(g(s.path, 'rev-parse', 'main'), pending)
    assert.equal(g(s.path, 'rev-parse', 'origin/main'), theirs)
    assert.deepEqual(warnings, [])
  })

  it('leaves another checked-out branch alone', async () => {
    const s = setup()
    const { m } = manager(s)
    await m.ensureAll()
    g(s.path, 'checkout', '-qb', 'side')
    const before = g(s.path, 'rev-parse', 'HEAD')
    s.push('b.txt')
    assert.deepEqual(await m.updateLocked(s.path), { ok: true })
    assert.equal(g(s.path, 'rev-parse', 'HEAD'), before)
    assert.equal(g(s.path, 'rev-parse', 'main'), before)
  })

  it('reports an empty remote, and follows it once it has commits', async () => {
    const s = setup()
    const empty = join(s.root, 'empty.git')
    g(s.root, 'init', '-q', '--bare', '-b', 'main', empty)
    const address = `file://${empty}`
    const { m, warnings } = manager(s, { addresses: [address] })
    const path = clonePath(s.reposDir, address)
    await m.ensureAll()
    assert.equal(m.problem(path), null)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /no default branch or no commits/)
    g(s.mate, 'push', '-q', empty, 'main')
    assert.deepEqual(await m.updateLocked(path), { ok: true })
    assert.ok(existsSync(join(path, 'a.txt')))
  })

  it('warns once about read-only access, naming the repo and the fix', async () => {
    const s = setup()
    const real = createSpawner()
    // A dry run runs no server hooks, so the refusal of a real host is faked.
    const spawner: Spawner = {
      ...real,
      run: async (cmd, args, o) =>
        args[0] === 'push'
          ? { code: 128, stdout: '', stderr: "fatal: unable to access 'https://u:hunter2@h/x.git/': The requested URL returned error: 403\n", signal: null, timedOut: false }
          : real.run(cmd, args, o),
    }
    const { m, clock, warnings } = manager(s, { spawner })
    await m.ensureAll()
    clock.t += 60_000
    m.refreshDue()
    await m.idle()
    assert.equal(warnings.length, 1)
    assert.ok(warnings[0]!.includes(s.address))
    assert.match(warnings[0]!, /cannot be released.*write access.*403/)
    assert.ok(!warnings[0]!.includes('hunter2'))
    assert.equal(m.problem(s.path), null)
  })

  it('warns once when git has no identity', async () => {
    const s = setup()
    const { m, warnings } = manager(s, { env: bareEnv })
    await m.ensureAll()
    await m.ensureAll()
    assert.equal(warnings.length, 1)
    assert.match(warnings[0]!, /user\.name.*user\.email/)
    assert.ok(warnings[0]!.includes(s.address))
  })

  it('isManaged: directly under reposDir only', () => {
    const s = setup()
    const { m } = manager(s, { addresses: [] })
    assert.ok(m.isManaged(join(s.reposDir, 'anything')))
    assert.ok(!m.isManaged(s.reposDir))
    assert.ok(!m.isManaged(join(s.reposDir, 'a', 'b')))
    assert.ok(!m.isManaged(`${s.reposDir}/../mate`))
    mkdirSync(s.reposDir)
    symlinkSync(s.mate, join(s.reposDir, 'link'))
    assert.ok(!m.isManaged(join(s.reposDir, 'link')))
  })

  it('recoverRejected saves the tip without overwriting, then resets to the remote', async () => {
    const s = setup()
    const { m, lock } = manager(s)
    await m.ensureAll()
    const recover = () => lock.run(s.path, () => m.recoverRejected({ path: s.path, id: 'abcd1234-ef' }))
    const first = commit(s.path, 'mine.txt')
    const theirs = s.push('theirs.txt')
    assert.deepEqual(await recover(), { ref: 'refs/nooted/saved/abcd1234-1000', sha: first })
    assert.equal(g(s.path, 'rev-parse', 'main'), theirs)
    assert.ok(!existsSync(join(s.path, 'mine.txt')))
    assert.equal(g(s.remote, 'rev-parse', 'main'), theirs)

    const second = commit(s.path, 'again.txt')
    assert.deepEqual(await recover(), { ref: 'refs/nooted/saved/abcd1234-1000-2', sha: second })
    assert.equal(g(s.path, 'rev-parse', 'refs/nooted/saved/abcd1234-1000'), first)
  })

  it('recoverRejected resets to the last known remote when the fetch fails, but never an unmanaged path', async () => {
    const s = setup()
    const { m, warnings } = manager(s)
    await m.ensureAll()
    const known = g(s.path, 'rev-parse', 'origin/main')
    const mine = commit(s.path, 'mine.txt')
    rmSync(s.remote, { recursive: true })
    assert.deepEqual(await m.recoverRejected({ path: s.path, id: 'x' }), { ref: 'refs/nooted/saved/x-1000', sha: mine })
    assert.equal(g(s.path, 'rev-parse', 'main'), known)
    assert.match(warnings.join(), /fetch failed.*saved as refs\/nooted\/saved\/x-1000/)

    const own = commit(s.mate, 'own.txt')
    await assert.rejects(m.recoverRejected({ path: s.mate, id: 'x' }), /refusing/)
    assert.equal((await m.updateLocked(s.mate)).ok, false)
    assert.equal(g(s.mate, 'rev-parse', 'main'), own)
    assert.equal(g(s.mate, 'for-each-ref', 'refs/nooted'), '')
  })

  it('stop() kills a clone under way and leaves nothing that looks complete', async () => {
    const s = setup()
    const real = createSpawner({ killGraceMs: 200 })
    // A clone that hangs until it is killed.
    const spawner: Spawner = {
      ...real,
      run: (cmd, args, o) => (args[0] === 'clone' ? real.run('sleep', ['60'], o) : real.run(cmd, args, o)),
    }
    const { m, warnings } = manager(s, { spawner })
    const done = m.ensureAll()
    await new Promise((r) => setTimeout(r, 50))
    m.stop()
    await done
    await m.idle()
    assert.equal(m.problem(s.path) === null, false)
    assert.deepEqual(warnings, [])
    assert.deepEqual(readdirSync(s.reposDir), [])
  })
})
