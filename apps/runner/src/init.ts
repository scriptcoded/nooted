import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TurnInput, TurnResult } from './agent.ts'
import type { Logger } from './log.ts'
import { REPO_CONFIG_PATH, RepoConfigError, parseRepoSettings } from './repo-config.ts'
import { MANIFEST_PATH, ManifestError, parseManifest } from './manifest.ts'
import type { PreviewManifest } from './manifest.ts'
import { commandEnv, describeFailedCheck, isolationEnv } from './procs.ts'
import type { PreviewRunner, SlotAllocator } from './procs.ts'
import { initPrompt } from './prompt.ts'
import type { RunningProcess, Spawner } from './spawn.ts'
import type { WorktreeManager } from './worktree.ts'

/** The only paths `init` may change in the user's checkout. */

/**
 * One line for progress output: the first line that is not blank or a comment, with `...` appended when the
 * command spans several lines (manifest steps are often whole scripts). The full text stays in the manifest and logs.
 */
export function summarizeCommand(cmd: string): string {
  const lines = cmd.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  const first = lines[0] ?? cmd.trim()
  const short = first.length > 100 ? `${first.slice(0, 97)}...` : first
  return lines.length > 1 ? `${short} (+${lines.length - 1} more lines)` : short
}

export const INIT_ALLOWED_PATHS = [MANIFEST_PATH, 'NOOTED.md', REPO_CONFIG_PATH]

const STEP_TIMEOUT_MS = 10 * 60_000

const INIT_SYSTEM_PROMPT = `You are preparing a repository for the Nooted runner. Phase: init. You may read the repository and write ONLY .nooted/preview.yml, NOOTED.md and .nooted/runner.yml; every other file is off limits. Never commit, push or change git configuration. There is no Nooted tool in this session. When done, reply with a short summary of what you wrote.`

export type InitDeps = {
  runTurn(input: TurnInput): Promise<TurnResult>
  spawner: Pick<Spawner, 'run'>
  worktrees: Pick<WorktreeManager, 'uniqueBranch' | 'create' | 'remove'>
  slots: SlotAllocator
  preview: Pick<PreviewRunner, 'runChecks' | 'runStep' | 'startServer' | 'waitReady'>
  logger: Pick<Logger, 'forRequest'>
  /** Where the person reads progress and results. */
  say(line: string): void
  /** Where the init logs live, for the report. */
  logDir: string
  turnTimeoutMs: number
  /** Aborts validation (SIGINT); teardown still runs. */
  signal?: AbortSignal
  randomId?: () => string
  /** The runner's global `origins` (normalized); a `url` outside it is flagged. */
  trustedOrigins?: string[]
  /** Names of the repo's git remotes (passed to the agent, which has no shell to ask). A failure is reported and init continues without. */
  listRemotes?(repo: string): Promise<string[]>
  /** Heartbeat while the agent works. Default: setInterval. Returns a stop function. Inject for tests. */
  startTicker?(fn: () => void, ms: number): () => void
  /** Clock for the heartbeat's elapsed time (default Date.now). */
  now?: () => number
  /** Milliseconds between heartbeat lines (default 15000). */
  heartbeatMs?: number
}

export const HEARTBEAT_MS = 15_000

function elapsed(ms: number): string {
  const s = Math.floor(ms / 1000)
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`
}

/** One `git status --porcelain` entry plus a content signature, so a further edit of an already-dirty file is noticed. */
export type RepoSnapshot = Map<string, string>

export async function snapshotRepo(spawner: Pick<Spawner, 'run'>, repo: string): Promise<RepoSnapshot> {
  const r = await spawner.run('git', ['status', '--porcelain', '-z', '--untracked-files=all'], {
    cwd: repo,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  if (r.code !== 0) throw new Error(`git status failed in ${repo}: ${r.stderr.trim() || `exit ${r.code}`}`)
  const out: RepoSnapshot = new Map()
  const parts = r.stdout.split('\0').filter(Boolean)
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!
    const code = entry.slice(0, 2)
    const path = entry.slice(3)
    // A rename/copy entry is followed by the original path as its own field.
    if (code[0] === 'R' || code[0] === 'C') {
      const from = parts[++i]
      if (from) out.set(from, `renamed-away`)
    }
    let sig: string
    try {
      sig = createHash('sha1').update(readFileSync(join(repo, path))).digest('hex')
    } catch {
      sig = 'absent'
    }
    out.set(path, `${code}:${sig}`)
  }
  return out
}

/** Paths whose entry differs between the two snapshots (added, changed or gone). */
export function changedBetween(before: RepoSnapshot, after: RepoSnapshot): string[] {
  const paths = new Set([...before.keys(), ...after.keys()])
  return [...paths].filter((p) => before.get(p) !== after.get(p)).sort()
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** What init needs of a project: where the repo is and how to label and run it (a resolved project or a config entry). */
export type InitProject = { id: string; name?: string; repo: string; model?: string; /** The project's Nooted origin, when known. */ origin?: string; /** The git remote the runner will use (config `remote`); default origin. */ remote?: string }

/** Returns the process exit code: 0 only when the manifest validated and the preview booted. */
export async function runInit(deps: InitDeps, project: InitProject): Promise<number> {
  const say = deps.say
  const repo = project.repo
  const label = project.name ?? project.id

  say(`Preparing ${label} (${repo}); the agent may only write ${INIT_ALLOWED_PATHS.join(' and ')}.`)
  const before = await snapshotRepo(deps.spawner, repo)
  const hadCommittedSettings =
    (await deps.spawner.run('git', ['cat-file', '-e', `HEAD:${REPO_CONFIG_PATH}`], { cwd: repo, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).code === 0

  const defaultRemote = project.remote ?? 'origin'
  let remotes: string[] | undefined
  try {
    remotes = await deps.listRemotes?.(repo)
  } catch (e) {
    say(`Could not list the git remotes (${errMsg(e)}); the agent is not told about them.`)
  }

  const agentLog = join(deps.logDir, 'init', 'agent.log')
  say(`Running the agent in ${repo} (this usually takes 1-5 minutes). Log: ${agentLog}`)
  const now = deps.now ?? Date.now
  const startedAt = now()
  const stopTicker = (deps.startTicker ?? ((fn, ms) => {
    const t = setInterval(fn, ms)
    t.unref?.()
    return () => clearInterval(t)
  }))(() => say(`  ...agent still working (${elapsed(now() - startedAt)})`), deps.heartbeatMs ?? HEARTBEAT_MS)
  let turn: TurnResult
  try {
    turn = await deps.runTurn({
      phase: 'init',
      cwd: repo,
      sessionId: (deps.randomId ?? randomUUID)(),
      resume: false,
      prompt: initPrompt(repo, { projectId: project.id, ...(project.origin ? { origin: project.origin } : {}) }, { ...(remotes ? { names: remotes } : {}), defaultRemote }),
      appendSystemPrompt: INIT_SYSTEM_PROMPT,
      ...(project.model ? { models: { triageModel: project.model, workModel: project.model } } : {}),
      timeoutMs: deps.turnTimeoutMs,
      logTo: deps.logger.forRequest('init', 'agent'),
    })
  } finally {
    stopTicker()
  }

  // The tool policy's path scoping was not verified against the real claude: check independently.
  const after = await snapshotRepo(deps.spawner, repo)
  const unexpected = changedBetween(before, after).filter((p) => !INIT_ALLOWED_PATHS.includes(p))
  if (unexpected.length) {
    say('')
    say('!!! The agent changed files it was not allowed to touch. Nothing was validated.')
    for (const p of unexpected) say(`!!!   ${p}`)
    say(`!!! They are left as they are in ${repo}: review them with \`git status\` / \`git diff\` and revert what you do not want.`)
    return 1
  }
  if (!turn.ok) {
    say(`The agent turn failed (${turn.reason}): ${turn.message}`)
    say(`Agent log: ${agentLog}`)
    return 1
  }
  if (turn.text.trim()) say(`\nAgent summary:\n${turn.text.trim()}\n`)

  if (hadCommittedSettings && changedBetween(before, after).includes(REPO_CONFIG_PATH)) {
    say(`NOTE: the agent modified the already committed ${REPO_CONFIG_PATH}. Review it with \`git diff ${REPO_CONFIG_PATH}\` before committing.`)
  }
  let settingsWritten = false
  try {
    const text = readFileSync(join(repo, REPO_CONFIG_PATH), 'utf8')
    settingsWritten = true
    const settings = parseRepoSettings(text, REPO_CONFIG_PATH)
    if (project.origin && settings.url !== project.origin) say(`WARNING: ${REPO_CONFIG_PATH} has url ${settings.url} but this project's Nooted origin is ${project.origin}. Fix it before committing.`)
    if (settings.project !== project.id) say(`WARNING: ${REPO_CONFIG_PATH} has project ${settings.project} but this project's id is ${project.id}. Fix it before committing.`)
    if (deps.trustedOrigins && !deps.trustedOrigins.includes(settings.url)) {
      say('')
      say(`!!! ${settings.url} (the url in ${REPO_CONFIG_PATH}) is NOT in the runner's trusted origins, so the runner will ignore this repo.`)
      say(`!!! Add this line to \`origins\` in the global runner config:`)
      say(`!!!   - ${settings.url}`)
      say('')
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      say(e instanceof RepoConfigError ? e.message : `Could not read ${REPO_CONFIG_PATH}: ${errMsg(e)}`)
      say('No preview was started. Fix the settings file (or run init again).')
      return 1
    }
  }

  let manifest: PreviewManifest
  try {
    manifest = parseManifest(readFileSync(join(repo, MANIFEST_PATH), 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') say(`The agent did not write ${MANIFEST_PATH}.`)
    else if (e instanceof ManifestError) say(e.message)
    else say(`Could not read ${MANIFEST_PATH}: ${errMsg(e)}`)
    say('No preview was started. Fix the manifest (or run init again).')
    return 1
  }

  const ok = await validatePreview(deps, project, manifest)
  say('')
  if (!ok) {
    say(`Not ready: the preview did not come up. Fix ${MANIFEST_PATH} (and NOOTED.md), then run init again or retry by hand.`)
    const kept = INIT_ALLOWED_PATHS.filter((p) => after.has(p))
    if (kept.length) {
      say(`Left in place for you to edit (deliberately not removed; nothing was committed): ${kept.map((f) => join(repo, f)).join(', ')}`)
    }
    say(`Logs: ${join(deps.logDir, 'init')} (agent.log, preview.log)`)
    return 1
  }
  say(`Ready: the preview booted in a throwaway worktree.`)
  const files = [MANIFEST_PATH, 'NOOTED.md', ...(settingsWritten ? [REPO_CONFIG_PATH] : [])]
  say(`Next: review ${files.map((f) => join(repo, f)).join(', ')}, then commit them yourself. Nothing was committed or pushed.`)
  say('The runner reads the preview manifest and NOOTED.md from this main checkout, never from worktrees; commit them so other clones get them too.')
  if (settingsWritten) say(`Repo settings (${REPO_CONFIG_PATH}) are read only from the committed default branch, so they take effect once the commit is merged or pushed there.`)
  return 0
}

/** requires -> install -> setup -> start -> ready in a throwaway worktree; always tears everything down. */
async function validatePreview(deps: InitDeps, project: InitProject, manifest: PreviewManifest): Promise<boolean> {
  const say = deps.say
  const repo = project.repo
  const rand = (deps.randomId ?? randomUUID)().replace(/[^a-z0-9]/gi, '').slice(0, 8).toLowerCase()
  const itemId = `init-check-${rand}`
  const sink = deps.logger.forRequest('init', 'preview')
  const logFile = join(deps.logDir, 'init', 'preview.log')

  let slot: number | null = null
  let branch: string | null = null
  let worktree: string | null = null
  let proc: RunningProcess | null = null
  let ranSetup = false
  let env: NodeJS.ProcessEnv = { ...process.env }

  const aborted = new Promise<never>((_, reject) => {
    const fire = () => reject(new Error('interrupted'))
    if (deps.signal?.aborted) fire()
    else deps.signal?.addEventListener('abort', fire, { once: true })
  })
  aborted.catch(() => {})
  const guard = <T>(p: Promise<T>): Promise<T> => Promise.race([p, aborted])

  try {
    const a = deps.slots.allocate()
    slot = a.slot
    branch = await deps.worktrees.uniqueBranch({ repo, branch: `nooted/init-check-${rand}` })
    say('Creating a throwaway worktree...')
    // Not guarded: an interrupt must not leave a created worktree unknown to the teardown below.
    worktree = (await deps.worktrees.create({ repo, branch })).path
    say(`  ${worktree} (branch ${branch}, port ${a.port})`)
    env = commandEnv(isolationEnv({ slot, port: a.port, itemId, manifestEnv: manifest.env }))

    if (manifest.requires?.length) {
      say('Running requires checks...')
      const failed = await guard(deps.preview.runChecks(manifest.requires, worktree, env))
      if (failed.length) {
        for (const f of failed) say(describeFailedCheck(f))
        return false
      }
    }
    const step = async (name: string, cmd: string | undefined): Promise<boolean> => {
      if (!cmd) return true
      say(`Running ${name}: ${summarizeCommand(cmd)}...`)
      const r = await guard(deps.preview.runStep(cmd, worktree!, env, sink, STEP_TIMEOUT_MS))
      if (r.timedOut) say(`The ${name} step timed out. Output: ${logFile}`)
      else if (r.code !== 0) say(`The ${name} step failed (exit code ${r.code}). Output: ${logFile}`)
      return !r.timedOut && r.code === 0
    }
    if (!(await step('install', manifest.install))) return false
    ranSetup = true
    if (!(await step('setup', manifest.setup))) return false

    say(`Starting the dev server: ${summarizeCommand(manifest.start)}...`)
    proc = deps.preview.startServer(manifest.start, worktree, env, sink)
    say(`Waiting for the preview to answer on port ${a.port} (up to ${manifest.ready.timeoutSeconds}s)...`)
    try {
      await guard(
        deps.preview.waitReady({ port: a.port, path: manifest.ready.path, timeoutSeconds: manifest.ready.timeoutSeconds, process: proc }),
      )
    } catch (e) {
      say(`The preview did not become ready: ${errMsg(e)}`)
      say(`Output: ${logFile}`)
      return false
    }
    return true
  } catch (e) {
    say(`Validation failed: ${errMsg(e)}`)
    say(`Output: ${logFile}`)
    return false
  } finally {
    // Teardown runs on success, failure and interrupt.
    if (proc || worktree) say('Tearing down...')
    if (proc) await proc.kill().catch((e) => say(`Could not stop the dev server: ${errMsg(e)}`))
    if (ranSetup && manifest.teardown && worktree) {
      await deps.preview
        .runStep(manifest.teardown, worktree, env, sink, STEP_TIMEOUT_MS)
        .then((r) => {
          if (r.code !== 0) say(`The manifest teardown exited ${r.code}.`)
        })
        .catch((e) => say(`The manifest teardown failed: ${errMsg(e)}`))
    }
    if (branch !== null && worktree !== null) {
      await deps.worktrees
        .remove({ repo, branch, force: true })
        .catch((e) => say(`Could not remove the throwaway worktree ${worktree} (branch ${branch}): ${errMsg(e)}; remove it with \`wt remove ${branch} -D -f\`.`))
    }
    if (slot !== null) deps.slots.release(slot)
  }
}
