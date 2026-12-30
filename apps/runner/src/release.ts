import { existsSync } from 'node:fs'
import { createRepoLock, type CloneManager, type RepoLock } from './clones.ts'
import * as gitOps from './git.ts'
import type { LogSink } from './log.ts'
import type { PreviewManifest } from './manifest.ts'
import { commandEnv, type PreviewRunner } from './procs.ts'
import type { ReleaseFn, ReleaseOptions, ReleaseOutcome } from './release-types.ts'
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
  /** Persists what a killed release needs to carry on. */
  record(request: TrackedRequest, patch: Partial<Pick<TrackedRequest, 'needsInstall' | 'preMergeTip'>>): void
  /** Timeout of the test, install and setup commands (default 10 minutes). */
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
/** How often one release brings the default branch in and tests before it gives up. */
const ATTEMPTS = 3

/**
 * Release procedure (runner-release spec): gates, then the default branch is merged into the request's branch,
 * tested there and squash-merged back. The default branch is resolved per call: for a normal
 * release via `worktrees.prepareRepo` (fetch; local default must equal the remote default, else
 * needs_attention rather than guess). For `resumePush` the local default is legitimately ahead of the
 * remote, so it is read from the recorded `<remote>/HEAD` instead (never re-merges).
 *
 * The repo's lock is held for prepareRepo, and again for merge + push (+ recovery), not while tests run.
 * A second lock of its own lets only one release per repo run at a time, without holding up new requests.
 */
export function createReleaser(deps: ReleaseDeps): ReleaseFn {
  const { spawner, worktrees } = deps
  const push = deps.push ?? gitOps.push
  const lock = deps.lock ?? createRepoLock()
  const releaseLock = createRepoLock()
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

  /** Undoes wt's squash of a release that did not get pushed, so the request can be approved again. */
  async function restore(request: TrackedRequest, log: LogSink): Promise<void> {
    const sha = request.preMergeTip
    const wt = request.worktreePath
    if (!sha || !wt || !existsSync(wt)) return
    try {
      if (await gitOps.restoreBranch(spawner, { cwd: wt, sha })) {
        request.preMergeTip = null
        deps.record(request, { preMergeTip: null })
      } else log.write(`the branch was not put back on ${short(sha)}: the worktree has uncommitted changes\n`)
    } catch (err) {
      log.write(`the branch could not be put back on ${short(sha)}: ${(err as Error).message}\n`)
    }
  }

  async function pushStep(repo: string, project: Pick<RequestSettings, 'remote'>, branch: string, request: TrackedRequest, log: LogSink): Promise<ReleaseOutcome> {
    const id = request.itemId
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
      await restore(request, log)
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
  async function resumeInterrupted(repo: string, project: Pick<RequestSettings, 'remote'>, request: TrackedRequest, approved: boolean, log: LogSink): Promise<ReleaseOutcome | null> {
    const id = request.itemId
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
    return pushStep(repo, project, branch, request, log)
  }

  /**
   * After a release that was killed between wt's squash and the end: the change is either on the remote, and so
   * released, or the branch goes back to what it was before. Returns an outcome only in the first case.
   */
  async function settleSquash(repo: string, project: Pick<RequestSettings, 'remote'>, request: TrackedRequest, log: LogSink): Promise<ReleaseOutcome | null> {
    const wt = request.worktreePath!
    const branch = await resumeDefaultBranch(repo, project.remote)
    if (branch && (await git(repo, ['fetch', project.remote])).code === 0) {
      const sha = await gitOps.tip(spawner, wt)
      // Only a finished squash: halfway through one, HEAD is the old base, which is on the remote too.
      const whole =
        (await gitOps.isClean(spawner, wt)) && (await git(wt, ['diff', '--quiet', request.preMergeTip!, sha])).code === 0
      if (whole && (await git(repo, ['merge-base', '--is-ancestor', sha, `refs/remotes/${project.remote}/${branch}`])).code === 0) {
        return { kind: 'released', commit: sha, message: `Merged and pushed ${branch} to ${project.remote} at ${short(sha)}.` }
      }
    }
    await restore(request, log)
    return null
  }

  /** What `main` added under the reviewed commit, for the comment; derived from git, so a killed release says the same. */
  async function broughtIn(cwd: string, reviewed: string, main: string) {
    const base = (await git(cwd, ['merge-base', reviewed, main])).stdout.trim()
    const commits = Number((await git(cwd, ['rev-list', '--count', `${base}..${main}`])).stdout.trim()) || 0
    if (!commits) return { commits, shared: [] as string[] }
    const mine = new Set(await gitOps.changedPaths(spawner, cwd, base, reviewed))
    return { commits, shared: (await gitOps.changedPaths(spawner, cwd, base, main)).filter((p) => mine.has(p)) }
  }

  /** `install` and `setup` again, after a merge brought something in. Returns why it failed, or null. */
  async function reinstall(request: TrackedRequest, manifest: PreviewManifest | null, cwd: string, log: LogSink, stopServer?: () => Promise<void>) {
    const commands = [['install', manifest?.install] as const, ['setup', manifest?.setup] as const].filter(([, cmd]) => cmd)
    if (commands.length) await stopServer?.()
    for (const [name, cmd] of commands) {
      const failed = await step(request, cwd, cmd!, log)
      if (failed) return `The ${name} step ${failed.why}, so nothing was merged. Last output:\n${failed.output}`
    }
    request.needsInstall = false
    deps.record(request, { needsInstall: false })
    return null
  }

  async function step(request: TrackedRequest, cwd: string, cmd: string, log: LogSink) {
    const res = await deps.previewRunner.runStep(cmd, cwd, commandEnv(deps.isolationEnv(request)), log, deps.testTimeoutMs ?? DEFAULT_TEST_TIMEOUT_MS)
    if (res.code === 0 && !res.timedOut) return null
    return { why: res.timedOut ? 'timed out' : `failed (exit ${res.code})`, output: tail(`${res.stdout}\n${res.stderr}`) }
  }

  async function release(request: TrackedRequest, project: RequestSettings, { dryRun, onStage, stopServer }: ReleaseOptions, log: LogSink): Promise<ReleaseOutcome> {
    const repo = project.repo
    const gate = (message: string): ReleaseOutcome => ({ kind: 'gate_failed', message })

    const readApproval = async () => {
      const fresh = await deps.readStatus(request)
      const approved = fresh.status === 'approved' && fresh.approved === true
      const refusal = `The request is not approved right now (status: ${fresh.status}${fresh.approved ? '' : ', approval withdrawn'}), so nothing was merged.`
      return { approved, refusal }
    }
    const { approved, refusal } = await readApproval()
    if (!dryRun && deps.clones?.isManaged(repo) && (await deps.clones.interruptedMerges(repo)).some((m) => m.id === request.itemId)) {
      const resumed = await lock.run(repo, () => resumeInterrupted(repo, project, request, approved, log))
      if (resumed) return resumed
    }
    const wtPath = request.worktreePath
    if (!dryRun && request.preMergeTip && wtPath && existsSync(wtPath)) {
      const released = await lock.run(repo, () => settleSquash(repo, project, request, log))
      if (released) return released
    }
    if (!approved) return gate(refusal)
    if (deps.isAgentTurnRunning(request)) return gate('An agent turn is still running for this request, so nothing was merged.')
    if (!wtPath || !existsSync(wtPath)) return gate('The request has no worktree on disk, so nothing was merged.')
    const reviewed = request.reviewedSha
    if (!reviewed) return gate('No reviewed commit is recorded for this request, so nothing was merged.')
    if (await gitOps.mergeInProgress(spawner, wtPath)) return gate('A merge is still open in the worktree, so nothing was merged.')
    const uncommitted = 'The worktree has uncommitted changes that were never reviewed, so nothing was merged.'
    if (!(await gitOps.isClean(spawner, wtPath))) return gate(uncommitted)

    /** Fetches; the default branch and its tip. */
    const prepare = async () => {
      const prep = await worktrees.prepareRepo({ repo, remote: project.remote })
      if (!prep.ok) return { ok: false as const, outcome: { kind: 'needs_attention', message: `Cannot release: ${prep.reason}.` } as ReleaseOutcome }
      const sha = (await git(repo, ['rev-parse', `refs/heads/${prep.defaultBranch}`])).stdout.trim()
      return { ok: true as const, branch: prep.defaultBranch, sha }
    }
    const first = await lock.run(repo, prepare)
    if (!first.ok) return first.outcome
    let main = first.sha
    const defaultBranch = first.branch

    const start = await gitOps.tip(spawner, wtPath)
    if (!(await gitOps.isApprovedTip(spawner, wtPath, { tip: start, reviewed, main }))) {
      return gate(`The branch is at ${short(start)} but the reviewed commit is ${short(reviewed)}; changes were made after review, so nothing was merged.`)
    }

    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      const sync = await gitOps.bringIn(spawner, {
        cwd: wtPath,
        ref: main,
        message: `Merge ${defaultBranch} into ${request.branch ?? 'the branch'}`,
        noFastForward: true,
        before: () => {
          request.needsInstall = true
          deps.record(request, { needsInstall: true })
        },
      })
      if (sync.kind === 'conflict') {
        return { kind: 'conflict', paths: sync.paths, message: `The change conflicts with ${defaultBranch} (${sync.paths.join(', ') || 'unknown files'}). Nothing was pushed.` }
      }
      const tip = await gitOps.tip(spawner, wtPath)
      const added = await broughtIn(wtPath, reviewed, main)
      const after = added.commits ? ` (after bringing in ${plural(added.commits, 'commit')} from ${defaultBranch})` : ''

      // Against the commit that was brought in, so only what the request itself changes counts.
      const paths = await gitOps.changedPaths(spawner, wtPath, main, tip)
      // Built-ins (.nooted/ incl. runner.yml, NOOTED.md, workflows, ...) always apply; settings only add extras.
      const protectedHits = gitOps.matchesProtected(paths, project.protectedPaths)
      if (protectedHits.length) {
        return gate(
          `This change touches protected files (${protectedHits.join(', ')}). It must go through normal review outside the runner, so nothing was merged.`,
        )
      }

      const manifest = deps.manifest(repo)
      if (request.needsInstall) {
        const failed = await reinstall(request, manifest, wtPath, log, stopServer)
        if (failed) return gate(`${failed}${after && `\n${after.trim()}`}`)
      }
      if (manifest?.test) {
        onStage?.('testing')
        const failed = await step(request, wtPath, manifest.test, log)
        if (failed) return gate(`The test command ${failed.why}${after}, so nothing was merged. Last output:\n${failed.output}`)
      }
      const dirty = await gitOps.dirtyPaths(spawner, wtPath)
      if (dirty.length) return gate(`Installing or testing left uncommitted changes in ${dirty.join(', ')}, so nothing was merged.`)

      onStage?.('releasing')
      const latest = await readApproval()
      if (!latest.approved) return gate(latest.refusal)
      const merged = await lock.run(repo, async (): Promise<ReleaseOutcome | { moved: string }> => {
        const now = await prepare()
        if (!now.ok) return now.outcome
        if (now.sha !== main) return { moved: now.sha }
        if (!(await gitOps.isClean(spawner, wtPath))) return gate(uncommitted)
        if ((await gitOps.tip(spawner, wtPath)) !== tip) return gate('The branch moved while it was being tested, so nothing was merged.')

        const marks = !dryRun && deps.clones?.isManaged(repo) ? deps.clones : null
        if (!dryRun) {
          request.preMergeTip = tip
          deps.record(request, { preMergeTip: tip })
        }
        await marks?.beginMerge({ path: repo, id: request.itemId })
        const merge = await worktrees.merge({ worktreePath: wtPath, defaultBranch, dryRun })
        if (!merge.ok) {
          // Only when the branch has not moved: otherwise the next start has to deal with it.
          if (marks && (await marks.interruptedMerges(repo)).some((m) => m.id === request.itemId && !m.merged)) await marks.endMerge({ path: repo, id: request.itemId })
          await restore(request, log)
          const why = merge.kind === 'conflict' ? `it conflicts with ${defaultBranch} (${merge.conflictedPaths.join(', ') || 'unknown files'})` : merge.message
          return { kind: 'needs_attention', message: `The merge failed: ${why}. Nothing was pushed.` }
        }

        if (dryRun) {
          const count = Number((await git(wtPath, ['rev-list', '--count', `${defaultBranch}..HEAD`])).stdout.trim()) || 0
          return {
            kind: 'dry_run',
            message: `Dry run: would squash-merge ${request.branch ?? 'the branch'} (${plural(count, 'commit')}, tip ${short(tip)}) into ${defaultBranch} and push to ${project.remote}. Files: ${paths.join(', ') || '(none)'}. Nothing was merged.`,
          }
        }

        return pushStep(repo, project, defaultBranch, request, log)
      })
      if ('moved' in merged) {
        main = merged.moved
        continue
      }
      if ((merged.kind === 'released' || merged.kind === 'dry_run') && added.commits) {
        const notes = [`It includes ${plural(added.commits, 'commit')} from ${defaultBranch}, merged without conflict.`]
        if (!manifest?.test) notes.push('The combination was not tested: there is no test command.')
        if (added.shared.length) notes.push(`Both sides changed ${added.shared.join(', ')}.`)
        return { ...merged, message: `${merged.message} ${notes.join(' ')}` }
      }
      return merged
    }
    return {
      kind: 'needs_attention',
      message: `${defaultBranch} moved during each of ${ATTEMPTS} test runs, so nothing was merged. Approve again when it is quieter.`,
    }
  }

  return async function releaseRequest(request, options) {
    const log = deps.log(request)
    try {
      // The settings the request started with (resolved from the committed default branch), never a live re-read.
      const project = request.settings
      if (!project) return { kind: 'needs_attention', message: 'This request has no resolved project settings, so nothing was merged.' }
      const repo = project.repo
      // A copy: what is recorded along the way is also noted here, whatever the store does with the original.
      const own = { ...request }

      return await releaseLock.run(repo, async (): Promise<ReleaseOutcome> => {
        if (!options.resumePush) return release(own, project, options, log)
        const def = await resumeDefaultBranch(repo, project.remote)
        if (!def) return { kind: 'needs_attention', message: 'Could not determine the default branch to retry the push.' }
        return lock.run(repo, () => pushStep(repo, project, def, own, log))
      })
    } catch (err) {
      return { kind: 'needs_attention', message: `Release failed unexpectedly: ${(err as Error).message}` }
    }
  }
}
