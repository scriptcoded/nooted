import { existsSync } from 'node:fs'
import { createRepoLock, type CloneManager, type RepoLock } from './clones.ts'
import * as gitOps from './git.ts'
import type { LogSink } from './log.ts'
import type { PreviewManifest } from './manifest.ts'
import { commandEnv, type PreviewRunner } from './procs.ts'
import type { ReleaseFn, ReleaseOutcome } from './release-types.ts'
import type { Spawner } from './spawn.ts'
import type { RequestSettings, TrackedRequest } from './state.ts'
import type { WorktreeManager } from './worktree.ts'

export const DEFAULT_TEST_TIMEOUT_MS = 10 * 60_000
export const DEFAULT_PUSH_RETRY_DELAY_MS = 2000

export type ReleaseDeps = {
  spawner: Spawner
  worktrees: WorktreeManager
  /** The lock shared with everything else that moves a repo's default branch. */
  lock?: RepoLock
  /** The runner's own clones, which are set back to the remote after a rejected push. */
  clones?: Pick<CloneManager, 'isManaged' | 'recoverRejected' | 'beginMerge' | 'endMerge' | 'interruptedMerges'>
  /** A FRESH read from Nooted (never cached state). */
  readStatus(request: TrackedRequest): Promise<{ status: string; approved: boolean }>
  isAgentTurnRunning(request: TrackedRequest): boolean
  /** Manifest from the trusted main checkout. */
  manifest(repoPath: string): PreviewManifest | null
  isolationEnv(request: TrackedRequest): Record<string, string>
  previewRunner: Pick<PreviewRunner, 'runStep'>
  log(request: TrackedRequest): LogSink
  /** Test command timeout (default 10 minutes). */
  testTimeoutMs?: number
  /** Pause before the single push retry (default 2s). */
  pushRetryDelayMs?: number
  sleep?: (ms: number) => Promise<void>
  /** Override for git.push (tests). Must never force. */
  push?: typeof gitOps.push
}

const tail = (text: string, lines = 30) => text.trimEnd().split('\n').slice(-lines).join('\n')
const short = (sha: string) => sha.slice(0, 8)
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`

/**
 * Release procedure (runner-release spec). The default branch is resolved per call: for a normal
 * release via `worktrees.prepareRepo` (final fetch; local default must equal the remote default, else
 * needs_attention rather than guess). For `resumePush` the local default is legitimately ahead of the
 * remote, so it is read from the recorded `<remote>/HEAD` instead (never re-merges).
 *
 * The repo's lock is held for prepareRepo, and again for merge + push (+ recovery), not while tests run.
 */
export function createReleaser(deps: ReleaseDeps): ReleaseFn {
  const { spawner, worktrees } = deps
  const push = deps.push ?? gitOps.push
  const lock = deps.lock ?? createRepoLock()
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))

  const git = (cwd: string, args: string[]) =>
    spawner.run('git', args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })

  async function resumeDefaultBranch(repo: string, remote: string): Promise<string | null> {
    const r = await git(repo, ['symbolic-ref', `refs/remotes/${remote}/HEAD`])
    const prefix = `refs/remotes/${remote}/`
    const out = r.stdout.trim()
    if (r.code === 0 && out.startsWith(prefix)) return out.slice(prefix.length)
    for (const n of ['main', 'master']) {
      if ((await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${n}`])).code === 0) return n
    }
    return null
  }

  /** In a clone of the runner's own nobody else can reconcile the branch, so it is set back here. */
  async function rejectedInClone(repo: string, id: string, branch: string, detail: string): Promise<ReleaseOutcome> {
    const intro = `The remote rejected the push to ${branch}, and nothing was forced.`
    try {
      const { ref, sha } = await deps.clones!.recoverRejected({ path: repo, id })
      await deps.clones!.endMerge({ path: repo, id })
      return {
        kind: 'needs_attention',
        message: `${intro} The merged change is kept as commit ${short(sha)} under ${ref} in ${repo}. The runner's clone is back on the remote's ${branch}, so other requests are unaffected. ${detail}`,
      }
    } catch (err) {
      return {
        kind: 'needs_attention',
        message: `${intro} The merged change is still on ${branch} in ${repo}: setting the runner's clone back failed (${(err as Error).message}), so other requests for this repository cannot start until that is fixed. ${detail}`,
      }
    }
  }

  async function pushStep(repo: string, project: Pick<RequestSettings, 'remote'>, branch: string, id: string, log: LogSink): Promise<ReleaseOutcome> {
    const localTip = async () => (await git(repo, ['rev-parse', `refs/heads/${branch}`])).stdout.trim()
    const once = () => push(spawner, { repo, remote: project.remote, branch })
    let res = await once()
    if (!res.ok && !res.rejected) {
      log.write(`push failed (${res.message}); retrying once\n`)
      await sleep(deps.pushRetryDelayMs ?? DEFAULT_PUSH_RETRY_DELAY_MS)
      res = await once()
    }
    if (res.ok) {
      const commit = await localTip()
      if (deps.clones?.isManaged(repo)) await deps.clones.endMerge({ path: repo, id })
      return { kind: 'released', commit, message: `Merged and pushed ${branch} to ${project.remote} at ${short(commit)}.` }
    }
    if (res.rejected) {
      if (deps.clones?.isManaged(repo)) return rejectedInClone(repo, id, branch, tail(res.message, 5))
      return {
        kind: 'needs_attention',
        message: `The remote rejected the push; the default branch (${branch}) moved. The change is merged locally but not pushed, and nothing was forced. ${tail(res.message, 5)}`,
      }
    }
    return {
      kind: 'push_pending',
      message: `The change is merged into local ${branch} but the push to ${project.remote} failed twice (${tail(res.message, 5)}); the runner will retry the push.`,
    }
  }

  /**
   * Concludes a release that a killed runner left between merge and push. null when there is none, so the release
   * starts from the beginning.
   */
  async function resumeInterrupted(repo: string, project: Pick<RequestSettings, 'remote'>, id: string, approved: boolean, log: LogSink): Promise<ReleaseOutcome | null> {
    const clones = deps.clones
    if (!clones?.isManaged(repo)) return null
    const left = (await clones.interruptedMerges(repo)).find((m) => m.id === id)
    if (!left) return null
    if (!left.merged) {
      await clones.endMerge({ path: repo, id })
      return null
    }
    if (!approved) {
      await clones.recoverRejected({ path: repo, id })
      await clones.endMerge({ path: repo, id })
      return null
    }
    log.write('an earlier release of this request was interrupted after its merge; only the push is left\n')
    const branch = await resumeDefaultBranch(repo, project.remote)
    if (!branch) return { kind: 'needs_attention', message: 'Could not determine the default branch to finish the interrupted release.' }
    // The push may have gone through before the runner was killed, and others may have pushed since.
    const fetched = await git(repo, ['fetch', project.remote])
    if (fetched.code === 0 && (await git(repo, ['merge-base', '--is-ancestor', left.sha, `refs/remotes/${project.remote}/${branch}`])).code === 0) {
      await clones.endMerge({ path: repo, id })
      return { kind: 'released', commit: left.sha, message: `Merged and pushed ${branch} to ${project.remote} at ${short(left.sha)}.` }
    }
    return pushStep(repo, project, branch, id, log)
  }

  return async function releaseRequest(request, { dryRun, resumePush, onStage }) {
    const log = deps.log(request)
    try {
      // The settings the request started with (resolved from the committed default branch), never a live re-read.
      const project = request.settings
      if (!project) return { kind: 'needs_attention', message: 'This request has no resolved project settings, so nothing was merged.' }
      const repo = project.repo

      if (resumePush) {
        const def = await resumeDefaultBranch(repo, project.remote)
        if (!def) return { kind: 'needs_attention', message: 'Could not determine the default branch to retry the push.' }
        return await lock.run(repo, () => pushStep(repo, project, def, request.itemId, log))
      }

      const gate = (message: string): ReleaseOutcome => ({ kind: 'gate_failed', message })

      const fresh = await deps.readStatus(request)
      const approved = fresh.status === 'approved' && fresh.approved === true
      if (!dryRun && deps.clones?.isManaged(repo) && (await deps.clones.interruptedMerges(repo)).some((m) => m.id === request.itemId)) {
        const resumed = await lock.run(repo, () => resumeInterrupted(repo, project, request.itemId, approved, log))
        if (resumed) return resumed
      }
      if (!approved) {
        return gate(`The request is not approved right now (status: ${fresh.status}${fresh.approved ? '' : ', approval withdrawn'}), so nothing was merged.`)
      }
      if (deps.isAgentTurnRunning(request)) return gate('An agent turn is still running for this request, so nothing was merged.')
      const wtPath = request.worktreePath
      if (!wtPath || !existsSync(wtPath)) return gate('The request has no worktree on disk, so nothing was merged.')
      if (!request.reviewedSha) return gate('No reviewed commit is recorded for this request, so nothing was merged.')
      const tip = await gitOps.tip(spawner, wtPath)
      if (tip !== request.reviewedSha) {
        return gate(`The branch is at ${short(tip)} but the reviewed commit is ${short(request.reviewedSha)}; changes were made after review, so nothing was merged.`)
      }
      if (!(await gitOps.isClean(spawner, wtPath))) return gate('The worktree has uncommitted changes that were never reviewed, so nothing was merged.')

      const prep = await lock.run(repo, () => worktrees.prepareRepo({ repo, remote: project.remote }))
      if (!prep.ok) return { kind: 'needs_attention', message: `Cannot release: ${prep.reason}.` }
      const defaultBranch = prep.defaultBranch

      const base = await gitOps.mergeBase(spawner, wtPath, defaultBranch)
      const paths = await gitOps.changedPaths(spawner, wtPath, base, tip)
      // Built-ins (.nooted/ incl. runner.yml, NOOTED.md, workflows, ...) always apply; settings only add extras.
      const protectedHits = gitOps.matchesProtected(paths, project.protectedPaths)
      if (protectedHits.length) {
        return gate(
          `This change touches protected files (${protectedHits.join(', ')}). It must go through normal review outside the runner, so nothing was merged.`,
        )
      }

      const manifest = deps.manifest(repo)
      if (manifest?.test) {
        onStage?.('testing')
        const res = await deps.previewRunner.runStep(
          manifest.test,
          wtPath,
          commandEnv(deps.isolationEnv(request)),
          log,
          deps.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
        )
        if (res.code !== 0 || res.timedOut) {
          const why = res.timedOut ? 'timed out' : `failed (exit ${res.code})`
          return gate(`The test command ${why}, so nothing was merged. Last output:\n${tail(`${res.stdout}\n${res.stderr}`)}`)
        }
      }

      onStage?.('releasing')
      return await lock.run(repo, async (): Promise<ReleaseOutcome> => {
        const marks = !dryRun && deps.clones?.isManaged(repo) ? deps.clones : null
        await marks?.beginMerge({ path: repo, id: request.itemId })
        const merge = await worktrees.merge({ worktreePath: wtPath, defaultBranch, dryRun })
        if (!merge.ok) {
          // Only when the branch has not moved: otherwise the next start has to deal with it.
          if (marks && (await marks.interruptedMerges(repo)).some((m) => m.id === request.itemId && !m.merged)) await marks.endMerge({ path: repo, id: request.itemId })
          if (merge.kind === 'conflict') {
            return {
              kind: 'needs_attention',
              message: `The change conflicts with ${defaultBranch} (${merge.conflictedPaths.join(', ') || 'unknown files'}). Nothing was pushed.`,
            }
          }
          return { kind: 'needs_attention', message: `The merge failed: ${merge.message}. Nothing was pushed.` }
        }

        if (dryRun) {
          const count = Number((await git(wtPath, ['rev-list', '--count', `${defaultBranch}..HEAD`])).stdout.trim()) || 0
          return {
            kind: 'dry_run',
            message: `Dry run: would squash-merge ${request.branch ?? 'the branch'} (${plural(count, 'commit')}, tip ${short(tip)}) into ${defaultBranch} and push to ${project.remote}. Files: ${paths.join(', ') || '(none)'}. Nothing was merged.`,
          }
        }

        return await pushStep(repo, project, defaultBranch, request.itemId, log)
      })
    } catch (err) {
      return { kind: 'needs_attention', message: `Release failed unexpectedly: ${(err as Error).message}` }
    }
  }
}
