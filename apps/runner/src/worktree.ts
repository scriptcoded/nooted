import type { CloneManager } from './clones.ts'
import type { LogSink } from './log.ts'
import type { Spawner } from './spawn.ts'

/**
 * Worktree manager over `wt` (worktrunk 0.83) and git, always via the Spawner.
 *
 * Verified on wt 0.83.0 (see worktree.test.ts, which runs the real binary):
 *
 * - `wt switch --create <branch> [-b <base>] --no-cd --no-hooks --format json` prints to stdout:
 *     { "action": "created", "branch": "nooted/abc", "path": "/abs/worktree/path",
 *       "created_branch": true, "base_branch": "main" }
 *   (human text goes to stderr). We rely on `path` only. Exit 1 when the branch already exists.
 *   Default worktree path is `<repo>.<branch with / -> ->` next to the repo.
 * - `wt remove <branch> -D --foreground --no-hooks --format json` (add `-f` to discard a dirty
 *   worktree) prints an array: [{ "kind": "worktree", "branch", "path", "branch_outcome": "deleted", ... }].
 *   Exit 1 with "No branch named ..." when it does not exist (we treat that as already removed)
 *   and "has uncommitted changes" when dirty without -f. We rely on the exit code and stderr text only.
 * - `wt merge --no-hooks --format json` (run inside the worktree; squashes, rebases, fast-forwards the
 *   LOCAL default branch, removes worktree+branch in the background, never pushes) prints to stdout:
 *     { "branch": "nooted/abc", "target": "main", "committed": bool, "squashed": bool,
 *       "rebased": bool, "merged": true, "removed": true }
 *   On a rebase conflict it exits 1, stdout has the same shape with "merged": false and
 *   "removed": null, stderr contains "Rebase onto main incomplete" and "CONFLICT (content): ...",
 *   and the rebase is LEFT OPEN in the worktree. We abort that rebase (`git rebase --abort`) so the
 *   worktree is back to its pre-merge state, and report kind 'conflict' with the conflicting paths.
 *   Background removal means the worktree directory may linger for a moment after merge returns.
 */

export type WorktreeManager = ReturnType<typeof createWorktreeManager>

export type PrepareResult = { ok: true; defaultBranch: string } | { ok: false; reason: string }

export type MergeResult =
  | {
      ok: true
      /** false for a dry run */
      merged: boolean
      dryRun: boolean
      /** Tip SHA of the local default branch after the merge (the commit to report); the unchanged tip for a dry run. */
      commit: string
      removed: boolean
    }
  | { ok: false; kind: 'conflict'; message: string; conflictedPaths: string[] }
  | { ok: false; kind: 'failed'; message: string }

/**
 * Branch name for a request: `nooted/<first 8 chars of the id, lowercased, anything outside
 * [a-z0-9] replaced by '-'>`. Two ids sharing their first 8 chars would collide; callers that
 * create worktrees use `uniqueBranch`, which appends `-2`, `-3`, ... until the name is free.
 */
export function branchFor(itemId: string): string {
  const short = itemId.slice(0, 8).toLowerCase().replace(/[^a-z0-9]/g, '-')
  return `nooted/${short || 'item'}`
}

/**
 * The remote's default branch: `refs/remotes/<remote>/HEAD`, asking the remote when that was never recorded,
 * else main/master. The returned branch may not exist yet (an empty remote); null when nothing names one.
 */
export async function resolveDefaultBranch(
  spawner: Spawner,
  { repo, remote, env, timeoutMs }: { repo: string; remote: string; env: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<string | null> {
  const git = (args: string[]) => spawner.run('git', args, { cwd: repo, env, timeoutMs })
  const prefix = `refs/remotes/${remote}/`
  const read = async () => {
    const r = await git(['symbolic-ref', `${prefix}HEAD`])
    const out = r.stdout.trim()
    return r.code === 0 && out.startsWith(prefix) ? out.slice(prefix.length) : null
  }
  const first = await read()
  if (first) return first
  // The remote HEAD may never have been recorded locally (e.g. `git init` + `remote add`).
  await git(['remote', 'set-head', remote, '--auto'])
  const second = await read()
  if (second) return second
  for (const name of ['main', 'master']) {
    if ((await git(['rev-parse', '--verify', '--quiet', `${prefix}${name}`])).code === 0) return name
  }
  return null
}

export function createWorktreeManager(deps: {
  spawner: Spawner
  log?: LogSink
  /** The runner's own clones, which may be fast-forwarded here; every other checkout is only inspected. */
  clones?: Pick<CloneManager, 'isManaged' | 'updateLocked'>
}) {
  const { spawner } = deps
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
  const say = (m: string) => deps.log?.write(m.endsWith('\n') ? m : m + '\n')

  async function git(cwd: string, args: string[]) {
    const r = await spawner.run('git', args, { cwd, env })
    return { ...r, out: r.stdout.trim() }
  }

  async function revParse(cwd: string, ref: string): Promise<string | null> {
    const r = await git(cwd, ['rev-parse', '--verify', '--quiet', ref])
    return r.code === 0 && r.out ? r.out : null
  }

  return {
    /** Name of the first free `branch`, `branch-2`, `branch-3`, ... in `repo`. */
    async uniqueBranch({ repo, branch }: { repo: string; branch: string }): Promise<string> {
      for (let n = 1; ; n++) {
        const candidate = n === 1 ? branch : `${branch}-${n}`
        const r = await git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`])
        if (r.code !== 0) return candidate
      }
    },

    /**
     * Fetches and checks the local default branch equals `<remote>/<default>`. A clone of the runner's own is
     * first fast-forwarded; for it the caller holds the repo's lock.
     */
    async prepareRepo({ repo, remote }: { repo: string; remote: string }): Promise<PrepareResult> {
      if (deps.clones?.isManaged(repo)) {
        const updated = await deps.clones.updateLocked(repo)
        if (!updated.ok) return updated
      } else {
        const fetch = await git(repo, ['fetch', remote])
        if (fetch.code !== 0) {
          return { ok: false, reason: `git fetch ${remote} failed: ${fetch.stderr.trim() || `exit ${fetch.code}`}` }
        }
      }
      const def = await resolveDefaultBranch(spawner, { repo, remote, env })
      if (!def) return { ok: false, reason: `could not determine the default branch of ${remote}` }
      const remoteRef = `${remote}/${def}`
      const remoteTip = await revParse(repo, `refs/remotes/${remote}/${def}`)
      if (!remoteTip) return { ok: false, reason: `${remoteRef} does not exist after fetching` }
      const localTip = await revParse(repo, `refs/heads/${def}`)
      if (!localTip) return { ok: false, reason: `there is no local ${def} branch; check it out first` }
      if (localTip === remoteTip) return { ok: true, defaultBranch: def }
      const counts = await git(repo, ['rev-list', '--left-right', '--count', `${def}...${remoteRef}`])
      const [ahead = 0, behind = 0] = counts.out.split(/\s+/).map(Number)
      const plural = (n: number) => `${n} commit${n === 1 ? '' : 's'}`
      if (ahead && behind) {
        return {
          ok: false,
          reason: `local ${def} has diverged from ${remoteRef} (${plural(ahead)} ahead, ${plural(behind)} behind); reconcile it first`,
        }
      }
      if (behind) return { ok: false, reason: `local ${def} is ${plural(behind)} behind ${remoteRef}; update it first` }
      return { ok: false, reason: `local ${def} is ${plural(ahead)} ahead of ${remoteRef}; push or reset it first` }
    },

    /** Creates a worktree on a new `branch` (from `base` or the default branch). Throws on failure. */
    async create({ repo, branch, base }: { repo: string; branch: string; base?: string }): Promise<{ path: string }> {
      const args = ['switch', '--create', branch]
      if (base) args.push('-b', base)
      args.push('--no-cd', '--no-hooks', '--format', 'json')
      const r = await spawner.run('wt', args, { cwd: repo, env })
      if (r.code !== 0) throw new Error(`wt switch --create ${branch} failed: ${r.stderr.trim() || `exit ${r.code}`}`)
      let path: unknown
      try {
        path = (JSON.parse(r.stdout) as { path?: unknown }).path
      } catch {
        // fall through
      }
      if (typeof path !== 'string' || !path) throw new Error(`wt switch printed no worktree path: ${r.stdout.slice(0, 200)}`)
      say(`worktree ${branch} at ${path}`)
      return { path }
    },

    /** Removes the worktree and deletes the branch (unless `keepBranch`). `force` discards uncommitted changes. Idempotent. */
    async remove({ repo, branch, force, keepBranch }: { repo: string; branch: string; force: boolean; keepBranch?: boolean }): Promise<void> {
      const args = keepBranch ? ['remove', branch, '--no-delete-branch', '--foreground', '--no-hooks'] : ['remove', branch, '-D', '--foreground', '--no-hooks']
      if (force) args.push('-f')
      const r = await spawner.run('wt', args, { cwd: repo, env })
      if (r.code === 0) return
      if (/No branch named/i.test(r.stderr)) return
      throw new Error(`wt remove ${branch} failed: ${r.stderr.trim() || `exit ${r.code}`}`)
    },

    /**
     * Squash-merges the worktree's branch into the LOCAL default branch (no push). The worktree and
     * branch are removed by wt. With `dryRun`, only checks (via `git merge-tree`) that it would merge cleanly.
     */
    async merge({
      worktreePath,
      defaultBranch,
      dryRun,
    }: {
      worktreePath: string
      defaultBranch: string
      dryRun?: boolean
    }): Promise<MergeResult> {
      const common = await git(worktreePath, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
      if (common.code !== 0) return { ok: false, kind: 'failed', message: `not a git worktree: ${common.stderr.trim()}` }
      const gitDir = common.out
      const defaultTip = async () => (await git(gitDir, [`--git-dir=${gitDir}`, 'rev-parse', `refs/heads/${defaultBranch}`])).out

      if (dryRun) {
        const r = await git(worktreePath, ['merge-tree', '--write-tree', '--name-only', defaultBranch, 'HEAD'])
        if (r.code === 1) {
          // Output: tree oid, then conflicted file names, then a blank line and informational messages.
          const lines = r.out.split('\n').slice(1)
          const end = lines.indexOf('')
          const paths = (end === -1 ? lines : lines.slice(0, end)).filter(Boolean)
          return { ok: false, kind: 'conflict', message: `would conflict with ${defaultBranch}`, conflictedPaths: paths }
        }
        if (r.code !== 0) return { ok: false, kind: 'failed', message: r.stderr.trim() || `git merge-tree exit ${r.code}` }
        return { ok: true, merged: false, dryRun: true, commit: await defaultTip(), removed: false }
      }

      const r = await spawner.run('wt', ['merge', defaultBranch, '--no-hooks', '--format', 'json'], { cwd: worktreePath, env })
      let parsed: { merged?: boolean; removed?: boolean | null } | null = null
      try {
        parsed = JSON.parse(r.stdout)
      } catch {
        // not JSON
      }
      if (r.code === 0 && parsed?.merged) {
        return { ok: true, merged: true, dryRun: false, commit: await defaultTip(), removed: parsed.removed === true }
      }
      const text = `${r.stderr}\n${r.stdout}`
      const rebasing = /Rebase onto .* incomplete|CONFLICT/.test(text)
      if (rebasing) {
        const files = await git(worktreePath, ['diff', '--name-only', '--diff-filter=U'])
        await git(worktreePath, ['rebase', '--abort'])
        return {
          ok: false,
          kind: 'conflict',
          message: `rebase onto ${defaultBranch} conflicted`,
          conflictedPaths: files.out.split('\n').filter(Boolean),
        }
      }
      return { ok: false, kind: 'failed', message: r.stderr.trim() || r.stdout.trim() || `wt merge exit ${r.code}` }
    },
  }
}
