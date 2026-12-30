import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import type { Logger } from './log.ts'
import type { RunResult, Spawner } from './spawn.ts'
import { resolveDefaultBranch } from './worktree.ts'

/**
 * Repos given by address: the runner's own clones under `<stateDir>/repos/`. Everything else in the runner
 * works on their paths. Only clones made here are ever fast-forwarded or reset.
 */

const NO_DEFAULT = 'the remote has no default branch or no commits yet (is it empty?)'

/** True for a `repos` entry meant as an address (valid or not); absolute paths never are. */
export function isGitAddress(entry: string): boolean {
  if (isAbsolute(entry)) return false
  // '@' catches malformed addresses carrying a secret, so they get the redacted message.
  return entry.startsWith('-') || entry.includes('://') || entry.includes('::') || entry.includes('@')
}

/** An entry as it may be shown in an error: no userinfo, no control characters. */
export function redactEntry(entry: string): string {
  return entry.replace(/^([A-Za-z0-9+.-]*:\/\/|).*@/s, '$1***@').replace(/[\x00-\x1f\x7f-\x9f]/g, '?')
}

/** Strips URL userinfo from git's output before it is logged. */
function stripUserinfo(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/'"]*@/gi, '$1')
}

/** `address` is what git gets; `key` is the normalized form that identifies the repo. */
export function parseGitAddress(entry: string): { address: string; key: string } {
  const bad = (why: string) => new Error(`repo address ${why}: ${redactEntry(entry)}`)
  if (entry.startsWith('-')) throw bad("must not start with '-'")
  if (/[\s\x00-\x1f\x7f-\x9f]/.test(entry)) throw bad('must not contain spaces or control characters')
  // `<transport>::<address>` runs a remote helper; `ext::` runs any command.
  if (/^[A-Za-z0-9+.-]*::/.test(entry)) throw bad('uses an unsupported transport')
  const trim = (path: string) => path.replace(/\/+$/, '').replace(/\.git$/, '').replace(/\/+$/, '')

  const url = /^([A-Za-z0-9+.-]+):\/\/([^/?#]*)(.*)$/.exec(entry)
  if (url) {
    const [, scheme = '', authority = '', path = ''] = url
    if (scheme !== 'https' && scheme !== 'ssh' && scheme !== 'file') throw bad('must use https://, ssh://, file:// or user@host:path')
    const at = authority.lastIndexOf('@')
    const user = at === -1 ? undefined : authority.slice(0, at)
    const host = authority.slice(at + 1)
    if (scheme === 'https' && user !== undefined) {
      throw bad("must not contain a user, password or token (set up git's credential helper instead)")
    }
    if (scheme === 'ssh' && user !== undefined && /:|%3a/i.test(user)) throw bad('must not contain a password (use an SSH key)')
    if (scheme !== 'file') {
      // Also catches an unescaped '/' or '#' in a password, which would otherwise pass as a port.
      if (!URL.canParse(entry) || !host || host.startsWith('-')) throw bad('is not a valid URL')
    }
    if (!trim(path)) throw bad('has no repository path')
    return { address: entry, key: `${scheme}://${user === undefined ? '' : `${user}@`}${host.toLowerCase()}${trim(path)}` }
  }

  const scp = /^([^/:@]+)@(\[[^\]/]*\]|[^/:@[]+):(.+)$/.exec(entry)
  if (scp) {
    const [, user = '', host = '', path = ''] = scp
    if (host.startsWith('-') || !trim(path)) throw bad('is not a valid user@host:path address')
    return { address: entry, key: `${user}@${host.toLowerCase()}:${trim(path)}` }
  }
  if (/^[^/]*:[^/]*@/.test(entry)) throw bad('must not contain a password or token')
  throw bad('is not an https://, ssh://, file:// or user@host:path address, nor an absolute path')
}

/** The repository's own name, as in the address: the last path segment, without `.git`. */
export function repoName(address: string): string {
  return parseGitAddress(address).key.split(/[/:]/).pop() ?? ''
}

/** `<reposDir>/<repo name>-<8 hex of sha256(key)>`. */
export function clonePath(reposDir: string, address: string): string {
  const { key } = parseGitAddress(address)
  const name = repoName(address).replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[.-]+/, '').slice(0, 60) || 'repo'
  return join(reposDir, `${name}-${createHash('sha256').update(key).digest('hex').slice(0, 8)}`)
}

export type RepoLock = ReturnType<typeof createRepoLock>

/** One FIFO queue per repo path, in this process. NOT re-entrant: `run` inside `run` for one repo deadlocks. */
export function createRepoLock() {
  const queues = new Map<string, { tail: Promise<unknown>; size: number }>()
  return {
    run<T>(repo: string, fn: () => Promise<T>): Promise<T> {
      const key = resolve(repo)
      const q = queues.get(key) ?? { tail: Promise.resolve(), size: 0 }
      queues.set(key, q)
      q.size++
      const result = q.tail.then(fn).finally(() => {
        if (--q.size === 0) queues.delete(key)
      })
      // A failure belongs to its caller, not to whoever is queued behind it.
      q.tail = result.catch(() => {})
      return result
    },
    busy(repo: string): boolean {
      return queues.has(resolve(repo))
    },
  }
}

export type CloneManager = ReturnType<typeof createCloneManager>

type Entry = { address: string; path: string }

export type InterruptedMerge = { id: string; sha: string; merged: boolean }

const MERGING = 'refs/nooted/merging/'
function mergeMark(id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) throw new Error(`unexpected request id ${JSON.stringify(id)}`)
  return MERGING + id
}

export function createCloneManager(deps: {
  reposDir: string
  /** Git addresses from `config.repos`; anything else must be filtered out by the caller. */
  addresses: string[]
  spawner: Spawner
  lock: RepoLock
  log: Pick<Logger, 'info' | 'warn'>
  now?: () => number
  updateIntervalMs?: number
  cloneTimeoutMs?: number
  fetchTimeoutMs?: number
  /** Base environment of every git call (default process.env). */
  env?: NodeJS.ProcessEnv
}) {
  const { spawner, lock, log } = deps
  const reposDir = resolve(deps.reposDir)
  const now = deps.now ?? Date.now
  const updateIntervalMs = deps.updateIntervalMs ?? 60_000
  const cloneTimeoutMs = deps.cloneTimeoutMs ?? 600_000
  const fetchTimeoutMs = deps.fetchTimeoutMs ?? 60_000
  const base = deps.env ?? process.env
  // Nothing may stop to ask for a password or a host key.
  const env = { ...base, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: base.GIT_SSH_COMMAND ?? 'ssh -oBatchMode=yes' }

  const byPath = new Map<string, Entry>()
  for (const a of deps.addresses) {
    const path = clonePath(reposDir, a)
    if (!byPath.has(path)) byPath.set(path, { address: a, path })
  }

  const cloneErrors = new Map<string, string>()
  const reported = new Map<string, Set<string>>()
  const lastAttempt = new Map<string, number>()
  const inflight = new Map<string, Promise<void>>()
  const identityChecked = new Set<string>()
  const pushChecked = new Set<string>()

  // Cancels background network work on shutdown; what a caller under the lock runs is left to finish.
  const stopper = new AbortController()

  const cloned = (path: string) => existsSync(join(path, '.git'))
  const nameOf = (path: string) => stripUserinfo(byPath.get(path)?.address ?? path)
  const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

  async function git(cwd: string, args: string[], timeoutMs = fetchTimeoutMs, signal?: AbortSignal) {
    const r = await spawner.run('git', args, { cwd, env, timeoutMs, ...(signal ? { signal } : {}) })
    return { ...r, out: r.stdout.trim() }
  }

  function why(r: RunResult, timeoutMs = fetchTimeoutMs): string {
    if (r.timedOut) return `timed out after ${Math.round(timeoutMs / 1000)}s`
    const lines = r.stderr.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('Cloning into'))
    return stripUserinfo(lines.join(' ')).slice(-1000) || `git exit ${r.code}`
  }

  async function revParse(cwd: string, ref: string): Promise<string | null> {
    const r = await git(cwd, ['rev-parse', '--verify', '--quiet', ref])
    return r.code === 0 && r.out ? r.out : null
  }

  /** Warns once per distinct reason per repo, until a success clears it. */
  function report(path: string, reason: string, message: string): void {
    if (stopper.signal.aborted) return
    const seen = reported.get(path) ?? new Set<string>()
    reported.set(path, seen)
    // git's own text can hold a varying time ("after 12 ms").
    const key = reason.replace(/\d+ ms\b/g, 'ms')
    if (seen.has(key)) return
    seen.add(key)
    log.warn(message)
  }

  /** The default branch and the remote's tip of it, or null when the remote has none. */
  async function defaultBranch(path: string): Promise<{ name: string; tip: string } | null> {
    const find = async () => {
      const name = await resolveDefaultBranch(spawner, { repo: path, remote: 'origin', env, timeoutMs: fetchTimeoutMs })
      const tip = name ? await revParse(path, `refs/remotes/origin/${name}`) : null
      return name && tip ? { name, tip } : null
    }
    const found = await find()
    if (found) return found
    // The recorded HEAD may point at a branch the remote has since renamed.
    await git(path, ['remote', 'set-head', 'origin', '--auto'])
    return find()
  }

  async function fetch(path: string, signal?: AbortSignal): Promise<string | null> {
    const r = await git(path, ['fetch', '--prune', 'origin'], fetchTimeoutMs, signal)
    return r.code === 0 ? null : `git fetch failed: ${why(r)}`
  }

  /**
   * Releases that began to merge and were not concluded. `merged` tells whether the default branch has moved since
   * (to `sha`), which only that release can have done: nothing else moves it while the mark is there.
   */
  async function mergesOf(path: string): Promise<InterruptedMerge[]> {
    const marks = await git(path, ['for-each-ref', '--format=%(refname) %(objectname)', MERGING])
    if (marks.code !== 0) throw new Error(`git for-each-ref failed: ${why(marks)}`)
    if (!marks.out) return []
    const def = await defaultBranch(path)
    const sha = def && (await revParse(path, `refs/heads/${def.name}^{commit}`))
    if (!sha) throw new Error(NO_DEFAULT)
    return marks.out.split('\n').map((line) => {
      const [ref = '', base = ''] = line.split(' ')
      return { id: ref.slice(MERGING.length), sha, merged: base !== sha }
    })
  }

  async function fastForward(path: string, signal?: AbortSignal): Promise<string | null> {
    const failed = await fetch(path, signal)
    if (failed) return failed
    const def = await defaultBranch(path)
    if (!def) return NO_DEFAULT
    const head = await git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
    if (head.out !== def.name) return null
    const local = await revParse(path, `refs/heads/${def.name}`)
    // While a release is under way the branch says whether its merge happened, so only the release moves it.
    if ((await mergesOf(path)).length > 0) return null
    // No local tip: cloned while the remote was empty.
    if (local) {
      if (local === def.tip) return null
      // Ahead (a push is pending) or diverged: fetching was all there is to do.
      if ((await git(path, ['merge-base', '--is-ancestor', local, def.tip])).code !== 0) return null
    }
    const merge = await git(path, ['merge', '--ff-only', `refs/remotes/origin/${def.name}`])
    return merge.code === 0 ? null : `could not fast-forward ${def.name}: ${why(merge)}`
  }

  async function updateLocked(path: string, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; reason: string }> {
    const dir = resolve(path)
    if (!isManaged(dir)) return { ok: false, reason: `${dir} is not a clone of the runner's own` }
    if (!cloned(dir)) return { ok: false, reason: 'not cloned yet' }
    let reason: string | null
    try {
      reason = await fastForward(dir, signal)
    } catch (err) {
      reason = stripUserinfo(errMsg(err))
    }
    if (reason === null) {
      reported.delete(dir)
      return { ok: true }
    }
    report(dir, reason, `${nameOf(dir)}: could not update the clone: ${reason}`)
    return { ok: false, reason }
  }

  /** Clones into a temporary name, so an interrupted clone is never mistaken for a complete one. */
  async function clone({ address, path }: Entry): Promise<string | null> {
    mkdirSync(reposDir, { recursive: true })
    const leftovers = `${basename(path)}.tmp-`
    for (const n of readdirSync(reposDir)) {
      if (n.startsWith(leftovers)) rmSync(join(reposDir, n), { recursive: true, force: true })
    }
    if (existsSync(path) && readdirSync(path).length > 0) return `${path} exists but is not a git clone; move or delete it`
    const tmp = `${path}.tmp-${process.pid}`
    try {
      const r = await git(reposDir, ['clone', '--origin', 'origin', '--', address, tmp], cloneTimeoutMs, stopper.signal)
      if (r.code !== 0) return why(r, cloneTimeoutMs)
      renameSync(tmp, path)
      return null
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }

  /** Warns, never blocks: discussing a request is useful without push access. */
  async function checkAccess(path: string): Promise<void> {
    if (!identityChecked.has(path)) {
      identityChecked.add(path)
      for (const ident of ['GIT_COMMITTER_IDENT', 'GIT_AUTHOR_IDENT']) {
        // useConfigOnly: an identity git would guess from the system's user and host names does not count.
        if ((await git(path, ['-c', 'user.useConfigOnly=true', 'var', ident])).code === 0) continue
        log.warn(
          `${nameOf(path)}: git has no user name or email, so changes cannot be committed; set them with \`git config --global user.name "Your Name"\` and \`git config --global user.email you@example.com\``,
        )
        break
      }
    }
  }

  async function checkPush(path: string): Promise<void> {
    if (pushChecked.has(path)) return
    const def = await defaultBranch(path)
    if (!def) return report(path, NO_DEFAULT, `${nameOf(path)}: could not update the clone: ${NO_DEFAULT}`)
    pushChecked.add(path)
    const refspec = `refs/remotes/origin/${def.name}:refs/heads/${def.name}`
    const r = await git(path, ['push', '--dry-run', 'origin', refspec], fetchTimeoutMs, stopper.signal)
    if (stopper.signal.aborted) return
    // "Behind" means someone pushed a moment ago, which says nothing about access.
    if (r.code === 0 || /non-fast-forward|fetch first/i.test(r.stderr)) return
    log.warn(
      `${nameOf(path)}: cannot push to ${def.name}, so approved changes cannot be released; give this machine's git credentials write access to the repo (${why(r)})`,
    )
  }

  /** Clones or updates one repo and runs its checks; joins an attempt already in flight. Never rejects. */
  function attempt(entry: Entry, say?: (line: string) => void): Promise<void> {
    const { address, path } = entry
    const running = inflight.get(path)
    if (running) return running
    lastAttempt.set(path, now())
    const work = async () => {
      const ready = await lock.run(path, async () => {
        if (stopper.signal.aborted) return false
        if (cloned(path)) return (await updateLocked(path, stopper.signal)).ok
        say?.(`Cloning ${address}…`)
        const reason = await clone(entry)
        if (reason !== null) {
          cloneErrors.set(path, reason)
          report(path, reason, `${nameOf(path)}: could not clone: ${reason}`)
          return false
        }
        cloneErrors.delete(path)
        reported.delete(path)
        return true
      })
      // The checks change nothing, so they run outside the lock.
      if (cloned(path)) await checkAccess(path)
      if (ready) await checkPush(path)
    }
    const p = work()
      .catch((err: unknown) => {
        const reason = stripUserinfo(errMsg(err))
        if (!cloned(path)) cloneErrors.set(path, reason)
        report(path, reason, `${nameOf(path)}: ${reason}`)
      })
      .finally(() => inflight.delete(path))
    inflight.set(path, p)
    return p
  }

  /** `path` with '..' and symlinks resolved, as far as it exists. */
  const real = (path: string) => {
    const p = resolve(path)
    return existsSync(p) ? realpathSync(p) : join(existsSync(dirname(p)) ? realpathSync(dirname(p)) : dirname(p), basename(p))
  }

  /** True for anything directly under reposDir, listed or not: tracked requests outlive their config entry. */
  function isManaged(path: string): boolean {
    return dirname(real(path)) === real(reposDir)
  }

  return {
    isManaged,
    /** Fetches and fast-forwards. The caller holds the lock. */
    updateLocked: (path: string) => updateLocked(path),

    /** Kills the clone or fetch under way and starts nothing more; `idle()` then resolves promptly. */
    stop(): void {
      stopper.abort()
    },

    entries(): Entry[] {
      return [...byPath.values()].map((e) => ({ ...e }))
    },

    /** Why there is no usable clone at `path`; null when it is cloned. */
    problem(path: string): string | null {
      const dir = resolve(path)
      return cloned(dir) ? null : (cloneErrors.get(dir) ?? 'not cloned yet')
    },

    async ensureAll(say?: (line: string) => void): Promise<void> {
      await Promise.all([...byPath.values()].map((e) => attempt(e, say)))
    },

    refreshDue(): void {
      if (stopper.signal.aborted) return
      for (const e of byPath.values()) {
        const last = lastAttempt.get(e.path)
        if (last === undefined || now() - last >= updateIntervalMs) void attempt(e)
      }
    },

    async idle(): Promise<void> {
      while (inflight.size > 0) await Promise.all(inflight.values())
    },

    /** Marks that the release of `id` is about to merge, so that a killed runner can be told apart. The caller holds the lock. */
    async beginMerge({ path, id }: { path: string; id: string }): Promise<void> {
      const def = await defaultBranch(path)
      if (!def) throw new Error(NO_DEFAULT)
      const r = await git(path, ['update-ref', mergeMark(id), `refs/heads/${def.name}`])
      if (r.code !== 0) throw new Error(`git update-ref failed: ${why(r)}`)
    },

    /** Removes the mark: the merge was pushed, set aside or never happened. The caller holds the lock. */
    async endMerge({ path, id }: { path: string; id: string }): Promise<void> {
      const r = await git(path, ['update-ref', '-d', mergeMark(id)])
      if (r.code !== 0) throw new Error(`git update-ref failed: ${why(r)}`)
    },

    /** Releases that began to merge in this clone and were not concluded. */
    interruptedMerges: async (path: string): Promise<InterruptedMerge[]> => (cloned(path) ? mergesOf(path) : []),

    /**
     * After a rejected push: keeps the default branch's tip under `refs/nooted/saved/` and resets the branch
     * to the remote's. The caller holds the lock. Throws, without resetting, when the tip could not be saved.
     */
    async recoverRejected({ path, id }: { path: string; id: string }): Promise<{ ref: string; sha: string }> {
      const dir = resolve(path)
      // Without its own .git, git would walk up and reset some enclosing repo.
      if (!isManaged(dir) || !cloned(dir)) throw new Error(`refusing to reset ${dir}: it is not a clone of the runner's own`)
      const must = async (args: string[]) => {
        const r = await git(dir, args)
        if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${why(r)}`)
      }
      const def = await defaultBranch(dir)
      if (!def) throw new Error(NO_DEFAULT)
      const sha = await revParse(dir, `refs/heads/${def.name}^{commit}`)
      if (!sha) throw new Error(`there is no local ${def.name} branch in ${dir}`)

      const short = id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8) || 'request'
      const stem = `refs/nooted/saved/${short}-${Math.floor(now() / 1000)}`
      let ref = stem
      for (let n = 2; ; n++) {
        // The empty old value makes git refuse to overwrite an existing ref.
        const r = await git(dir, ['update-ref', ref, sha, ''])
        if (r.code === 0) break
        if (!(await revParse(dir, ref))) throw new Error(`git update-ref failed: ${why(r)}`)
        ref = `${stem}-${n}`
      }

      const failed = await fetch(dir)
      // Staying ahead would refuse every later request; the commit is safe and an update catches up later.
      if (failed) log.warn(`${nameOf(dir)}: ${failed}; resetting to the last known origin/${def.name} (the commit is saved as ${ref})`)
      const head = await git(dir, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
      if (head.out !== def.name) await must(['checkout', '--force', def.name])
      await must(['reset', '--hard', `refs/remotes/origin/${def.name}`])
      return { ref, sha }
    },
  }
}
