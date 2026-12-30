import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Spawner } from './spawn.ts'

/** Git helpers over the Spawner. None of them ever force-pushes. */

const env = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0' })

async function git(spawner: Spawner, cwd: string, args: string[]) {
  const r = await spawner.run('git', args, { cwd, env: env() })
  return { ...r, out: r.stdout.trim() }
}

async function must(spawner: Spawner, cwd: string, args: string[]): Promise<string> {
  const r = await git(spawner, cwd, args)
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim() || `exit ${r.code}`}`)
  return r.out
}

export async function tip(spawner: Spawner, cwd: string): Promise<string> {
  return must(spawner, cwd, ['rev-parse', 'HEAD'])
}

/** Paths with uncommitted (staged or not) or untracked changes; a rename lists both names. */
export async function dirtyPaths(spawner: Spawner, cwd: string): Promise<string[]> {
  // Not `must`: it trims, and a porcelain line may start with a space.
  const r = await git(spawner, cwd, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])
  if (r.code !== 0) throw new Error(`git status failed: ${r.stderr.trim() || `exit ${r.code}`}`)
  return r.stdout.split('\0').filter(Boolean).map((line) => line.slice(3))
}

/** True when there are no uncommitted (staged or not) and no untracked changes. */
export async function isClean(spawner: Spawner, cwd: string): Promise<boolean> {
  return (await dirtyPaths(spawner, cwd)).length === 0
}

/**
 * Settings of every merge the runner makes or re-computes. Hooks would run outside its control, a remembered
 * resolution would look like a clean merge, and the rest must be the same for the merge and for the check of it.
 */
const MERGE_CONFIG = ['-c', 'core.hooksPath=/dev/null', '-c', 'rerere.enabled=false', '-c', 'merge.renormalize=false']

export async function mergeInProgress(spawner: Spawner, cwd: string): Promise<boolean> {
  return (await git(spawner, cwd, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])).code === 0
}

export async function unmergedPaths(spawner: Spawner, cwd: string): Promise<string[]> {
  const out = await must(spawner, cwd, ['diff', '--name-only', '--diff-filter=U', '-z'])
  return [...new Set(out.split('\0').filter(Boolean))]
}

export async function abortMerge(spawner: Spawner, cwd: string): Promise<void> {
  await must(spawner, cwd, ['merge', '--abort'])
}

async function isAncestor(spawner: Spawner, cwd: string, commit: string, of: string): Promise<boolean> {
  return (await git(spawner, cwd, ['merge-base', '--is-ancestor', commit, of])).code === 0
}

/**
 * Git's automatic merge of two commits, without touching the worktree. Attributes are read from `ours`, which is
 * what a merge made with `ours` checked out reads. git before 2.41 cannot be told that and reads the worktree,
 * which only differs when a merge changed .gitattributes, and then a merge is refused rather than accepted.
 */
async function mergeTree(spawner: Spawner, cwd: string, ours: string, theirs: string): Promise<{ tree: string; conflicts: string[] }> {
  const args = [...MERGE_CONFIG, 'merge-tree', '--write-tree', '--name-only', '-z', ours, theirs]
  let r = await git(spawner, cwd, [`--attr-source=${ours}`, ...args])
  if (r.code === 129 && /attr-source/.test(r.stderr)) r = await git(spawner, cwd, args)
  if (r.code !== 0 && r.code !== 1) throw new Error(`git merge-tree failed: ${r.stderr.trim() || `exit ${r.code}`}`)
  // Output: tree oid, the conflicted paths, an empty field and informational messages.
  const [tree = '', ...rest] = r.stdout.split('\0')
  const end = rest.indexOf('')
  return { tree: tree.trim(), conflicts: r.code === 0 ? [] : rest.slice(0, end === -1 ? rest.length : end) }
}

export type BroughtIn =
  /** The branch already had everything. */
  | { kind: 'none' }
  | { kind: 'merged'; commits: number; /** Files that both sides changed. */ shared: string[] }
  | { kind: 'conflict'; paths: string[] }

export type BringInOptions = {
  cwd: string
  /** What to merge in: the default branch or a commit of it. */
  ref: string
  /** Subject of the merge commit. */
  message: string
  /** Make a merge commit even where git would fast-forward, so the reviewed commit stays the first parent. */
  noFastForward?: boolean
  /** On a conflict, leave the merge open in the worktree for it to be resolved. Otherwise the worktree is untouched. */
  leaveConflict?: boolean
  /** Commit uncommitted work under this subject before merging. */
  leftovers?: string
  /** Told before anything is merged, with the paths that are expected to conflict. */
  before?: (conflicts: string[]) => void
}

/** Merges `ref` into the branch checked out in `cwd`. */
export async function bringIn(spawner: Spawner, o: BringInOptions): Promise<BroughtIn> {
  const { cwd } = o
  const theirs = await must(spawner, cwd, ['rev-parse', '--verify', `${o.ref}^{commit}`])
  if (await isAncestor(spawner, cwd, theirs, 'HEAD')) return { kind: 'none' }
  if (o.leftovers !== undefined && !(await isClean(spawner, cwd))) await snapshotCommit(spawner, { cwd, message: o.leftovers })
  const ours = await tip(spawner, cwd)
  const predicted = (await mergeTree(spawner, cwd, ours, theirs)).conflicts
  if (predicted.length && !o.leaveConflict) return { kind: 'conflict', paths: predicted }
  const commits = Number(await must(spawner, cwd, ['rev-list', '--count', `${ours}..${theirs}`]))
  const base = await must(spawner, cwd, ['merge-base', ours, theirs])
  const mine = new Set(await changedPaths(spawner, cwd, base, ours))
  const shared = (await changedPaths(spawner, cwd, base, theirs)).filter((p) => mine.has(p))
  o.before?.(predicted)
  const r = await git(spawner, cwd, [
    ...MERGE_CONFIG,
    'merge',
    '--strategy=ort',
    o.noFastForward ? '--no-ff' : '--ff',
    '--no-squash',
    '--commit',
    '--no-edit',
    '--no-autostash',
    '-m',
    o.message,
    theirs,
  ])
  if (r.code === 0) return { kind: 'merged', commits, shared }
  const failed = new Error(`git merge failed: ${r.stderr.trim() || r.out || `exit ${r.code}`}`)
  if (!(await mergeInProgress(spawner, cwd))) throw failed
  const paths = [...new Set([...predicted, ...(await unmergedPaths(spawner, cwd))])]
  if (!paths.length || !o.leaveConflict) await abortMerge(spawner, cwd)
  // Merged, but not committed, for example because signing failed: not a conflict.
  if (!paths.length) throw failed
  return { kind: 'conflict', paths }
}

/** Those of `paths` that still hold conflict markers. A deleted file, a link or a folder holds none. */
export function unresolvedPaths(cwd: string, paths: string[]): string[] {
  return paths.filter((p) => {
    const file = join(cwd, p)
    let regular = false
    try {
      regular = lstatSync(file).isFile()
    } catch {
      // deleted
    }
    return regular && /^(<{7}|>{7})/m.test(readFileSync(file, 'utf8'))
  })
}

/**
 * The release gate: `tip` is the reviewed commit, or that commit with only clean merges of `main` on it. Derived
 * from git alone: walking first parents down to `reviewed`, every commit is a merge of something on `main` whose
 * content is exactly what git's automatic merge of its parents gives.
 */
export async function isApprovedTip(spawner: Spawner, cwd: string, o: { tip: string; reviewed: string; main: string }): Promise<boolean> {
  let commit = o.tip
  while (commit !== o.reviewed) {
    const [, first, second, ...more] = (await must(spawner, cwd, ['rev-list', '--parents', '-n', '1', commit])).split(' ')
    if (!first || !second || more.length) return false
    if (!(await isAncestor(spawner, cwd, second, o.main))) return false
    const auto = await mergeTree(spawner, cwd, first, second)
    if (auto.conflicts.length || auto.tree !== (await must(spawner, cwd, ['rev-parse', `${commit}^{tree}`]))) return false
    commit = first
  }
  return true
}

/**
 * Puts a branch that was squashed, but not released, back on `sha`. Only when the index and the files are exactly
 * that commit's content, so nothing uncommitted can be lost. False when the branch was left alone.
 */
export async function restoreBranch(spawner: Spawner, { cwd, sha }: { cwd: string; sha: string }): Promise<boolean> {
  if ((await tip(spawner, cwd)) === sha) return true
  if ((await git(spawner, cwd, ['symbolic-ref', '--quiet', 'HEAD'])).code !== 0) return false
  if ((await git(spawner, cwd, ['diff', '--cached', '--quiet', sha])).code !== 0) return false
  if ((await git(spawner, cwd, ['diff', '--quiet', sha])).code !== 0) return false
  if ((await must(spawner, cwd, ['ls-files', '--others', '--exclude-standard'])) !== '') return false
  await must(spawner, cwd, ['reset', '--quiet', '--hard', sha])
  return true
}

/** `git add -A`, then commits if anything is staged or a merge is open. Returns the resulting tip. */
export async function snapshotCommit(
  spawner: Spawner,
  { cwd, message }: { cwd: string; message: string },
): Promise<{ sha: string; committed: boolean }> {
  await must(spawner, cwd, ['add', '-A'])
  // A merge is committed even when its resolution equals HEAD: the commit is what records it.
  const merging = await mergeInProgress(spawner, cwd)
  const diff = await git(spawner, cwd, ['diff', '--cached', '--quiet'])
  if (diff.code === 0 && !merging) return { sha: await tip(spawner, cwd), committed: false }
  if (diff.code !== 0 && diff.code !== 1) throw new Error(`git diff --cached failed: ${diff.stderr.trim()}`)
  await must(spawner, cwd, [...(merging ? MERGE_CONFIG : []), 'commit', '--no-verify', '-m', message])
  return { sha: await tip(spawner, cwd), committed: true }
}

export async function mergeBase(spawner: Spawner, cwd: string, defaultBranch: string): Promise<string> {
  return must(spawner, cwd, ['merge-base', defaultBranch, 'HEAD'])
}

/** Paths changed between base and head; a rename lists both the old and the new path. */
export async function changedPaths(spawner: Spawner, cwd: string, base: string, head: string): Promise<string[]> {
  const out = await must(spawner, cwd, ['diff', '--name-status', '-M', '-z', `${base}..${head}`])
  const parts = out.split('\0')
  const paths = new Set<string>()
  for (let i = 0; i < parts.length; ) {
    const status = parts[i++]
    if (!status) continue
    const n = status[0] === 'R' || status[0] === 'C' ? 2 : 1
    for (let k = 0; k < n; k++) {
      const p = parts[i++]
      if (p) paths.add(p)
    }
  }
  return [...paths]
}

/** Protected by the runner-release spec; entries ending in '/' are directories, others exact paths. */
export const BUILTIN_PROTECTED = [
  '.nooted/',
  'NOOTED.md',
  '.config/wt.toml',
  '.claude/',
  '.github/workflows/',
]

function globToRegExp(glob: string): RegExp {
  let g = glob.replace(/^\.?\//, '')
  if (g.endsWith('/')) g += '**'
  let re = ''
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++
        if (g[i + 1] === '/') {
          i++
          re += '(?:.*/)?'
        } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`)
}

/**
 * Returns the paths that match the built-in protected list, any top-level `.git*` file
 * (.gitignore, .gitattributes, .gitmodules, ...), or the project's `extraGlobs`
 * (`*` within a segment, `**` across segments, trailing `/` = whole directory).
 */
export function matchesProtected(paths: string[], extraGlobs: string[] = []): string[] {
  const res = [...BUILTIN_PROTECTED, ...extraGlobs].map(globToRegExp)
  return paths.filter((p) => {
    const path = p.replace(/^\.\//, '')
    if (/^\.git[^/]*$/.test(path)) return true
    return res.some((r) => r.test(path))
  })
}

export type PushResult = { ok: true } | { ok: false; rejected: boolean; message: string }

/** Pushes `branch` to `remote` as a plain fast-forward push: never --force, --force-with-lease or a '+' refspec. */
export async function push(
  spawner: Spawner,
  { repo, remote, branch }: { repo: string; remote: string; branch: string },
): Promise<PushResult> {
  const refspec = `refs/heads/${branch.replace(/^\+/, '')}:refs/heads/${branch.replace(/^\+/, '')}`
  const r = await git(spawner, repo, ['push', remote, refspec])
  if (r.code === 0) return { ok: true }
  const message = (r.stderr.trim() || r.stdout.trim() || `git push exit ${r.code}`).slice(-2000)
  const rejected = /\[(remote )?rejected\]|non-fast-forward|fetch first|failed to push some refs.*(behind|rejected)|tip of your current branch is behind/is.test(
    `${r.stderr}\n${r.stdout}`,
  )
  return { ok: false, rejected, message }
}

async function refExists(spawner: Spawner, cwd: string, ref: string): Promise<boolean> {
  const r = await git(spawner, cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  return r.code === 0
}

/**
 * Reads `path` as committed on the repo's default branch, never from a working tree. Offline: it does NOT
 * fetch, so the caller fetches when it prepares the repo. Prefers `<remote>/<default>` (default taken from
 * `refs/remotes/<remote>/HEAD`, else main/master), falling back to the local default branch (main/master)
 * when the remote-tracking ref is missing. Returns `null` when the file is absent on that branch; throws on a
 * git failure or when no default branch can be found.
 */
export async function readCommittedFile(
  spawner: Spawner,
  { repo, remote, path }: { repo: string; remote: string; path: string },
): Promise<{ content: string; ref: string } | null> {
  const prefix = `refs/remotes/${remote}/`
  const head = await git(spawner, repo, ['symbolic-ref', `${prefix}HEAD`])
  const names = head.code === 0 && head.out.startsWith(prefix) ? [head.out.slice(prefix.length)] : ['main', 'master']
  let ref: string | undefined
  for (const n of names) if (await refExists(spawner, repo, `${prefix}${n}`)) ref = `${remote}/${n}`
  if (!ref) {
    for (const n of names) if (await refExists(spawner, repo, `refs/heads/${n}`)) ref = n
  }
  if (!ref) throw new Error(`could not find the default branch of ${repo} (no ${remote}/main, ${remote}/master, main or master)`)
  const ls = await git(spawner, repo, ['ls-tree', '--name-only', ref, '--', path])
  if (ls.code !== 0) throw new Error(`git ls-tree ${ref} failed: ${ls.stderr.trim() || `exit ${ls.code}`}`)
  if (ls.out === '') return null
  const content = await must(spawner, repo, ['show', `${ref}:${path}`])
  return { content, ref }
}

/** Names of the repo's configured remotes (`git remote`). Throws on a git failure. */
export async function listRemotes(spawner: Spawner, repo: string): Promise<string[]> {
  const out = await must(spawner, repo, ['remote'])
  return out.split('\n').map((s) => s.trim()).filter(Boolean)
}

export type SaveWorkOptions = {
  /** The main checkout (refs live here). */
  repo: string
  /** The request's worktree directory (may be gone). */
  worktree: string
  /** The request's branch. */
  branch: string
  /** What is about to happen to the request; goes into the snapshot commit message. */
  kind: 'dismissed' | 'done'
  /** Item id: its first 8 characters name the saved ref. */
  id: string
  /** Default branch to compare against; detected from the main checkout's HEAD (else main/master) when omitted. */
  defaultBranch?: string
  /** Unix milliseconds (default Date.now). */
  now?: () => number
  /** Worktree existence check (default fs.existsSync). */
  exists?: (path: string) => boolean
}

export type SaveWorkResult = { saved: false } | { saved: true; ref: string; sha: string }

/**
 * Safety net before a worktree and branch are deleted: commits uncommitted work and points the hidden ref
 * `refs/nooted/saved/<short-id>-<unix-seconds>` at the branch tip (reachable, so gc keeps it, and not in the branch list).
 * Nothing to save (no commits beyond the default branch, clean tree) returns `{ saved: false }`. Any git failure throws.
 */
export async function saveWork(spawner: Spawner, o: SaveWorkOptions): Promise<SaveWorkResult> {
  const now = o.now ?? Date.now
  const exists = o.exists ?? existsSync
  const short = o.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8) || 'request'
  let sha: string
  if (exists(o.worktree)) {
    sha = (await snapshotCommit(spawner, { cwd: o.worktree, message: `Nooted request ${short}: work in progress when the request was ${o.kind}` })).sha
  } else {
    if (!(await refExists(spawner, o.repo, `refs/heads/${o.branch}`))) return { saved: false }
    sha = await must(spawner, o.repo, ['rev-parse', `refs/heads/${o.branch}^{commit}`])
  }
  let def = o.defaultBranch
  if (!def) {
    const head = await git(spawner, o.repo, ['symbolic-ref', '--short', 'HEAD'])
    def = head.code === 0 && head.out ? head.out : undefined
  }
  if (!def) {
    for (const n of ['main', 'master']) if (await refExists(spawner, o.repo, `refs/heads/${n}`)) def = n
  }
  if (!def) throw new Error(`could not find the default branch of ${o.repo}`)
  const base = await must(spawner, o.repo, ['merge-base', `refs/heads/${def}`, sha])
  if (base === sha) return { saved: false }
  const ref = `refs/nooted/saved/${short}-${Math.floor(now() / 1000)}`
  await must(spawner, o.repo, ['update-ref', ref, sha])
  return { saved: true, ref, sha }
}

/** The helpers a round needs (see OrchestratorDeps.git), over one spawner. */
export function bindGit(spawner: Spawner) {
  return {
    snapshotCommit: (o: { cwd: string; message: string }) => snapshotCommit(spawner, o),
    saveWork: (o: SaveWorkOptions) => saveWork(spawner, o),
    bringIn: (o: BringInOptions) => bringIn(spawner, o),
    mergeInProgress: (cwd: string) => mergeInProgress(spawner, cwd),
    unmergedPaths: (cwd: string) => unmergedPaths(spawner, cwd),
    unresolvedPaths: async (cwd: string, paths: string[]) => unresolvedPaths(cwd, paths),
    abortMerge: (cwd: string) => abortMerge(spawner, cwd),
    restoreBranch: (o: { cwd: string; sha: string }) => restoreBranch(spawner, o),
  }
}
