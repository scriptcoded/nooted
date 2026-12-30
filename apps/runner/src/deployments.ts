import type { ReleaseModel } from '@nooted/shared/request-status'
import { NeedsLoginError } from './auth.ts'
import type { RepoLock } from './clones.ts'
import type { Logger } from './log.ts'
import type { DeploymentEntry, DeploymentReport, NootedClient } from './nooted-client.ts'
import type { ResolvedProject } from './projects.ts'
import type { Spawner } from './spawn.ts'
import { projectKey } from './state.ts'

/**
 * Finds out which merged changes each environment of an app is running: the app's version URL says which commit
 * that is, and git says whether a merge is part of it. Nothing is kept here but caches; Nooted holds what is
 * waiting and what was last reported. No agent is involved, so a usage limit does not stop it.
 */

export const CHECK_INTERVAL_MS = 60_000
const FETCH_INTERVAL_MS = 5 * 60_000
const VERSION_TIMEOUT_MS = 10_000
const MAX_ANSWER_BYTES = 4096
const GIT_TIMEOUT_MS = 60_000
const MAX_CACHED = 5000
const FULL_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

type Environment = 'dev' | 'production'
type Version = { ok: true; commit: string } | { ok: false; reason: string; missing?: boolean }

export type DeploymentCheckerDeps = {
  nootedFor(origin: string): Pick<NootedClient, 'listDeployments' | 'setDeployment'>
  spawner: Spawner
  /** The lock shared with everything else that works on a repo. */
  lock: RepoLock
  logger: Pick<Logger, 'info' | 'warn'>
  fetch?: typeof fetch
  now?: () => number
  /** How long a version URL may take to answer (default 10 s). */
  timeoutMs?: number
}

export type DeploymentChecker = {
  /** Starts a round over the projects with `deploy` when one is due and none is running. Resolves when that round ends; never rejects. */
  tick(projects: ResolvedProject[]): Promise<void>
  /** Cuts a round short, for shutdown. */
  stop(): void
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

export function createDeploymentChecker(deps: DeploymentCheckerDeps): DeploymentChecker {
  const { spawner, lock, logger } = deps
  const now = deps.now ?? Date.now
  const get = deps.fetch ?? fetch
  const timeoutMs = deps.timeoutMs ?? VERSION_TIMEOUT_MS
  const stopper = new AbortController()
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -oBatchMode=yes' }

  let running = false
  let startedAt: number | null = null
  /** Whether a commit contains a merge, which never changes once git can tell. */
  const ancestry = new Map<string, boolean>()
  const fetchedAt = new Map<string, number>()
  /** What was last logged about each thing that is wrong; forgotten when it works again. */
  const problems = new Map<string, string>()

  function problem(key: string, message: string, level: 'info' | 'warn' = 'warn'): void {
    if (stopper.signal.aborted || problems.get(key) === message) return
    problems.set(key, message)
    logger[level](message)
  }

  /** Reads a version URL. The body is never logged or passed on; only the commit it names leaves here. */
  async function readVersion(url: string): Promise<Version> {
    const timeout = AbortSignal.timeout(timeoutMs)
    try {
      const res = await get(url, { redirect: 'manual', signal: AbortSignal.any([stopper.signal, timeout]) })
      if (res.status !== 200) {
        await res.body?.cancel()
        return { ok: false, reason: `answered ${res.status}`, missing: res.status === 404 }
      }
      const chunks: Uint8Array[] = []
      let size = 0
      // Leaving the loop early cancels the rest of the body.
      for await (const chunk of res.body ?? []) {
        size += chunk.byteLength
        if (size > MAX_ANSWER_BYTES) return { ok: false, reason: 'answered more than 4 KiB' }
        chunks.push(chunk)
      }
      let commit: unknown
      try {
        commit = (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { commit?: unknown } | null)?.commit
      } catch {
        // The parser's message quotes the body.
        return { ok: false, reason: 'did not answer with JSON' }
      }
      if (typeof commit !== 'string' || !FULL_HASH.test(commit)) return { ok: false, reason: 'did not answer with a full commit hash in "commit"' }
      return { ok: true, commit }
    } catch (e) {
      if (timeout.aborted) return { ok: false, reason: `did not answer within ${Math.round(timeoutMs / 1000)}s` }
      const cause = (e as { cause?: { code?: string } }).cause
      return { ok: false, reason: `could not be reached (${cause?.code ?? errMsg(e)})` }
    }
  }

  const git = (repo: string, args: string[]) => spawner.run('git', args, { cwd: repo, env, timeoutMs: GIT_TIMEOUT_MS, signal: stopper.signal })

  /** Whether `deployed` contains `merge`; undefined when git cannot tell, usually because it lacks a commit. */
  async function includes(repo: string, merge: string, deployed: string): Promise<boolean | undefined> {
    // Both become arguments of git.
    if (!FULL_HASH.test(merge) || !FULL_HASH.test(deployed)) return undefined
    const key = `${repo}\0${merge}\0${deployed}`
    const known = ancestry.get(key)
    if (known !== undefined) return known
    const { code } = await git(repo, ['merge-base', '--is-ancestor', merge, deployed])
    if (code !== 0 && code !== 1) return undefined
    if (ancestry.size >= MAX_CACHED) ancestry.clear()
    ancestry.set(key, code === 0)
    return code === 0
  }

  /** Fetches, at most every 5 minutes per repo. True when it did and it worked. Moves no local branch. */
  async function fetchRemote(repo: string, remote: string): Promise<boolean> {
    const last = fetchedAt.get(repo)
    // abs: a clock that stepped back must not stop the fetches.
    if (last !== undefined && Math.abs(now() - last) < FETCH_INTERVAL_MS) return false
    fetchedAt.set(repo, now())
    return (await lock.run(repo, () => git(repo, ['fetch', remote]))).code === 0
  }

  async function checkProject(p: ResolvedProject, versions: Map<string, Promise<Version>>): Promise<void> {
    const deploy = p.deploy!
    const release: ReleaseModel = deploy.release
    const key = projectKey(p.origin, p.projectId)
    const client = deps.nootedFor(p.origin)
    const waiting: DeploymentEntry[] = await client.listDeployments(p.projectId)
    problems.delete(`list ${key}`)
    if (!waiting.length) return

    const live = new Map<Environment, (boolean | undefined)[]>()
    let fetched: boolean | undefined
    for (const name of ['dev', 'production'] as const) {
      const url = deploy[name]
      if (!url) continue
      let reading = versions.get(url)
      if (!reading) versions.set(url, (reading = readVersion(url)))
      const version = await reading
      if (!version.ok) {
        // Expected until the environment runs a version that has the URL.
        problem(`url ${key} ${name}`, `${p.repo}: the ${name} version URL ${url} ${version.reason}`, version.missing ? 'info' : 'warn')
        continue
      }
      problems.delete(`url ${key} ${name}`)
      const results: (boolean | undefined)[] = []
      for (const item of waiting) results.push(await includes(p.repo, item.mergeCommit, version.commit))
      live.set(name, results)
      if (!results.includes(undefined)) {
        problems.delete(`git ${key} ${name}`)
        continue
      }
      // After a fetch that worked, the next round says whether that was all it took.
      fetched ??= await fetchRemote(p.repo, p.remote)
      if (!fetched) {
        problem(`git ${key} ${name}`, `${p.repo}: cannot tell what ${name} includes: git does not have the commit it runs, or a merge commit`)
      }
    }

    let failed = false
    for (const [i, item] of waiting.entries()) {
      const devLive = live.get('dev')?.[i]
      const productionLive = live.get('production')?.[i]
      const report: DeploymentReport = {
        release,
        ...(devLive !== undefined && devLive !== item.devLive ? { devLive } : {}),
        ...(productionLive !== undefined && productionLive !== item.productionLive ? { productionLive } : {}),
      }
      if (item.release === release && report.devLive === undefined && report.productionLive === undefined) continue
      try {
        await client.setDeployment(item.itemId, report)
        logger.info(`${item.itemId}: deployment reported (dev: ${devLive ?? 'unknown'}, production: ${productionLive ?? 'unknown'})`)
      } catch (e) {
        if (e instanceof NeedsLoginError) throw e
        failed = true
        problem(`report ${key}`, `${p.repo}: could not report a deployment to ${p.origin}: ${errMsg(e)}`)
      }
    }
    if (!failed) problems.delete(`report ${key}`)
  }

  async function round(projects: ResolvedProject[]): Promise<void> {
    const versions = new Map<string, Promise<Version>>()
    for (const p of projects) {
      if (stopper.signal.aborted) return
      try {
        await checkProject(p, versions)
      } catch (e) {
        // The origin is marked (client registry); it is checked again once it works.
        if (e instanceof NeedsLoginError) continue
        problem(`list ${projectKey(p.origin, p.projectId)}`, `${p.repo}: checking deployments failed: ${errMsg(e)}`)
      }
    }
  }

  return {
    async tick(projects) {
      const checked = projects.filter((p) => p.deploy)
      if (running || !checked.length || stopper.signal.aborted) return
      if (startedAt !== null && Math.abs(now() - startedAt) < CHECK_INTERVAL_MS) return
      startedAt = now()
      running = true
      try {
        await round(checked)
      } finally {
        running = false
      }
    },
    stop: () => stopper.abort(),
  }
}
