import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { agentEnv, createAgentDriver } from './agent.ts'
import type { AbortableAgentDriver, TurnInput } from './agent.ts'
import { adoptLegacyAuth, authSecrets } from './auth.ts'
import { createClientRegistry, guardedClient } from './clients.ts'
import { createCloneManager, createRepoLock, isGitAddress } from './clones.ts'
import type { CloneManager, RepoLock } from './clones.ts'
import { chromiumPathOf, defaultPaths, legacyOriginOf, trustedOrigins } from './config.ts'
import type { Config } from './config.ts'
import * as gitOps from './git.ts'
import { createGoAccess, goKeyFile, readGoKey } from './go.ts'
import { createLogger, createRedactor } from './log.ts'
import type { Logger, Redactor } from './log.ts'
import { loadGuidance, loadManifest } from './manifest.ts'
import { normalizeOrigin, originSlug } from './origin.ts'
import { checkPreviewDomain, previewHostFor, readTunnelId, SHARED_LOG_ID, sharedTunnelLog } from './preview-domain.ts'
import { createDeploymentChecker } from './deployments.ts'
import { createOrchestrator } from './orchestrator.ts'
import type { Orchestrator } from './orchestrator.ts'
import { createPreviewRunner, createSlotAllocator, isolationEnv } from './procs.ts'
import type { PreviewRunner, SlotAllocator } from './procs.ts'
import { createProjectRegistry } from './projects.ts'
import { createPreviewRouter } from './router.ts'
import { createReleaser } from './release.ts'
import { createBrowserManager, createScreenshotService } from './screenshot.ts'
import { createSpawner } from './spawn.ts'
import type { Spawner } from './spawn.ts'
import { createStateStore, requestKey } from './state.ts'
import { createToolServer } from './tools.ts'
import { createUsageReader } from './usage.ts'
import { createNamedTunnelManager, createTunnelManager } from './tunnel.ts'
import { createWorktreeManager } from './worktree.ts'
import type { WorktreeManager } from './worktree.ts'

export type RuntimeOptions = {
  dryRun: boolean
  configPath?: string
  env?: NodeJS.ProcessEnv
  /** Receives every runner log line (already redacted), e.g. to mirror it on stderr. */
  echo?: (line: string) => void
  /** For tests: the claude and cloudflared to run and the fetch of the preview domain check. */
  claude?: string
  cloudflared?: string
  fetch?: typeof fetch
}

export type Runtime = {
  orchestrator: Orchestrator
  /** Kills every in-flight `claude` turn (they resolve as failed turns). Call AFTER orchestrator.shutdown() has started. */
  abortAgents(): void
  /** Clones the repos listed by address that are missing, saying so per clone. Aborting `signal` kills the work. */
  cloneRepos(say: (line: string) => void, signal: AbortSignal): Promise<void>
  /** Closes the tool server, browser and Nooted clients and flushes state. */
  close(): Promise<void>
}

/** Where `adopt` drops requests for a running (or the next) `run` to pick up. */
export function adoptInbox(stateDir: string): string {
  return join(stateDir, 'adopt')
}

/** `origin` may be omitted (older files): then the project id must be unique across the resolved projects. */
export type AdoptRequest = { itemId: string; projectId: string; origin?: string }

/** Atomically writes an adoption request file (tmp + rename, mode 0600). */
export function enqueueAdoption(stateDir: string, req: AdoptRequest): string {
  const dir = adoptInbox(stateDir)
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${req.origin ? `${originSlug(req.origin)}-` : ''}${req.itemId}.json`)
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(req) + '\n', { mode: 0o600 })
  renameSync(tmp, file)
  return file
}

/** Resolved state/log locations for a config (config overrides, else the XDG defaults). */
export function resolveDirs(config: Config, env: NodeJS.ProcessEnv = process.env) {
  const paths = defaultPaths(env)
  const stateDir = config.stateDir ?? paths.stateDir
  return {
    /** Legacy single token file (adopted into authDir for the old config's url). */
    authFile: paths.authFile,
    /** Per-origin token files. */
    authDir: paths.authDir,
    stateDir,
    stateFile: join(stateDir, 'state.json'),
    logDir: config.logDir ?? (config.stateDir ? join(stateDir, 'logs') : paths.logDir),
  }
}

/** The manager of the runner's own clones for the addresses in `repos`. Creating it clones nothing. */
export function createClones(
  config: Config,
  deps: { spawner: Spawner; lock: RepoLock; log: Pick<Logger, 'info' | 'warn'>; env?: NodeJS.ProcessEnv },
): CloneManager {
  return createCloneManager({
    reposDir: join(resolveDirs(config, deps.env).stateDir, 'repos'),
    addresses: config.repos.filter(isGitAddress),
    spawner: deps.spawner,
    lock: deps.lock,
    log: deps.log,
  })
}

/** The pieces shared by `run` and `init`: spawner, logging with redaction, agent driver, clones, worktrees, slots, preview runner. */
export function createBasics(config: Config, opts: Pick<RuntimeOptions, 'env' | 'echo' | 'claude'> = {}) {
  const dirs = resolveDirs(config, opts.env)
  const spawner = createSpawner()
  // The tokens of EVERY origin's auth file, re-read on every redaction: tokens rotate and origins come and go.
  const tokens = authSecrets(dirs.authDir, [dirs.authFile])
  const keyFile = goKeyFile(defaultPaths(opts.env).configDir)
  const redactor: Redactor = createRedactor(() => [...tokens(), readGoKey(keyFile) ?? ''])
  const logger: Logger = createLogger(dirs.logDir, redactor, opts.echo ? { echo: opts.echo } : {})
  const agent: AbortableAgentDriver = createAgentDriver({ spawner, log: logger, ...(opts.claude ? { binary: opts.claude } : {}) })
  const lock = createRepoLock()
  const clones = createClones(config, { spawner, lock, log: logger, ...(opts.env ? { env: opts.env } : {}) })
  const worktrees: WorktreeManager = createWorktreeManager({ spawner, clones })
  const slots: SlotAllocator = createSlotAllocator({ portBase: config.portBase, portCount: config.portCount })
  const preview: PreviewRunner = createPreviewRunner({ spawner, log: logger })
  return { dirs, spawner, logger, agent, lock, clones, worktrees, slots, preview, goKeyFile: keyFile }
}

/** Builds every real dependency of the orchestrator from the config. No business logic. */
export async function createRuntime(config: Config, opts: RuntimeOptions): Promise<Runtime> {
  const { dirs, spawner, logger, agent, lock, clones, worktrees, slots, preview, goKeyFile: keyFile } = createBasics(config, opts)
  const trusted = trustedOrigins(config)
  // An old single auth.json belongs to the old config's `url`: move it to that origin's file (when trusted).
  adoptLegacyAuth({
    legacyFile: dirs.authFile,
    authDir: dirs.authDir,
    legacyOrigin: config.url ? normalizeOrigin(config.url) : undefined,
    trustedOrigins: trusted,
    log: (m) => logger.info(m),
  })
  const state = createStateStore(dirs.stateFile, Date.now, { legacyOrigin: legacyOriginOf(config) })
  state.load()

  // What a previous process recorded is stale: this process's registry is the truth from here on.
  if (state.state.origins) {
    delete state.state.origins
    state.save()
  }
  // Persist sign-in transitions so `status` (which has no running process to ask) can tell which origin needs `login`.
  const clients = createClientRegistry({
    authDir: dirs.authDir,
    trustedOrigins: trusted,
    log: (m) => logger.warn(m),
    onOriginStatus: (origin, status) => {
      state.setOriginSignIn(
        origin,
        status.state === 'needs_login' ? { needsLogin: true, ...(status.detail ? { detail: status.detail } : {}), since: Date.now() } : null,
      )
      try {
        state.save()
      } catch (e) {
        logger.warn(`Could not save sign-in state: ${e instanceof Error ? e.message : String(e)}`)
      }
    },
  })
  const projects = createProjectRegistry({ config, spawner, clones, log: { write: (c) => logger.warn(c.trimEnd()) } })
  // Every call goes through the registry's guard, so a login problem marks only that origin.
  const nootedFor = (origin: string) => guardedClient(clients, origin)
  const domain = config.previewDomain
  const binary = opts.cloudflared ? { binary: opts.cloudflared } : {}
  const logFile = sharedTunnelLog(dirs.logDir)
  const router = createPreviewRouter()
  const shared = domain
    ? createNamedTunnelManager({
        spawner,
        log: logger,
        router,
        tunnelId: readTunnelId(domain.credentialsFile),
        credentialsFile: domain.credentialsFile,
        configFile: join(dirs.stateDir, 'cloudflared.yml'),
        logSink: logger.forRequest(SHARED_LOG_ID, 'tunnel'),
        logFile,
        ...binary,
      })
    : null
  const tunnels = shared ?? createTunnelManager({ spawner, log: logger, ...binary })
  /** Ends the startup check of the preview domain. */
  const checking = new AbortController()

  const chromiumPath = chromiumPathOf(config, opts.env)
  const browser = createBrowserManager({
    ...(chromiumPath ? { chromiumPath } : {}),
    log: (line) => logger.warn(line),
  })
  const screenshots = createScreenshotService({
    browser,
    log: logger,
  })
  const tools = createToolServer({ screenshots, log: logger, host: '127.0.0.1', port: 0 })
  await tools.start()

  // The orchestrator's own job map also covers previews, release and teardown, so "a turn is running"
  // is tracked here, around the agent driver, by Claude session id.
  const turnsBySession = new Map<string, number>()
  const trackedAgent = {
    async runTurn(input: TurnInput) {
      turnsBySession.set(input.sessionId, (turnsBySession.get(input.sessionId) ?? 0) + 1)
      try {
        return await agent.runTurn(input)
      } finally {
        const n = (turnsBySession.get(input.sessionId) ?? 1) - 1
        if (n <= 0) turnsBySession.delete(input.sessionId)
        else turnsBySession.set(input.sessionId, n)
      }
    },
  }

  const release = createReleaser({
    spawner,
    record: (request, patch) => {
      state.update(requestKey(request.origin, request.itemId), patch)
      state.save()
    },
    worktrees,
    lock,
    clones,
    // Authoritative fresh read. The scan starts at 0: TrackedRequest.updatedAt is the runner's own
    // clock, not the item's activity time, so it cannot be used as a lower bound.
    readStatus: async (request) => {
      const s = await nootedFor(request.origin).getStatus(request.itemId, { projectId: request.projectId })
      return { status: s.status, approved: s.approved }
    },
    isAgentTurnRunning: (request) => {
      const sessionId = state.get(requestKey(request.origin, request.itemId))?.sessionId
      return sessionId !== undefined && turnsBySession.has(sessionId)
    },
    manifest: loadManifest,
    isolationEnv: (request) => {
      if (request.slot === null) throw new Error(`Request ${request.itemId} has no preview slot`)
      if (!request.settings) throw new Error(`Request ${request.itemId} has no resolved project settings`)
      return isolationEnv({
        slot: request.slot,
        port: slots.portFor(request.slot),
        itemId: request.itemId,
        manifestEnv: loadManifest(request.settings.repo)?.env,
        previewHost: previewHostFor(state, domain?.domain, requestKey(request.origin, request.itemId)),
      })
    },
    previewRunner: preview,
    log: (request) => logger.forRequest(request.itemId, 'release', request.origin),
  })

  mkdirSync(dirs.stateDir, { recursive: true })
  const usage = createUsageReader({ spawner, cwd: dirs.stateDir, env: agentEnv(), log: logger, ...(opts.claude ? { binary: opts.claude } : {}) })

  const go = createGoAccess({ keyFile, configDir: join(dirs.stateDir, 'claude-go'), log: logger, ...(opts.fetch ? { fetch: opts.fetch } : {}) })

  const inner = createOrchestrator({
    config,
    state,
    nootedFor,
    originStatus: (origin) => clients.status(origin),
    projects,
    worktrees,
    lock,
    clones,
    git: gitOps.bindGit(spawner),
    loadManifest,
    loadGuidance,
    slots,
    preview,
    tunnels,
    ...(domain ? { previewDomain: domain.domain } : {}),
    agent: trackedAgent,
    tools,
    release,
    deployments: createDeploymentChecker({ nootedFor, spawner, lock, logger }),
    usage,
    go,
    logger,
    heartbeatFile: join(dirs.stateDir, 'heartbeat'),
    ...(opts.dryRun ? { dryRun: true } : {}),
  })

  // `nooted-runner adopt` drops files into <stateDir>/adopt; hand them to the orchestrator while running.
  const inbox = adoptInbox(dirs.stateDir)
  let draining = false
  async function drainInbox(): Promise<void> {
    if (draining) return
    draining = true
    try {
      let names: string[]
      try {
        names = readdirSync(inbox).filter((n) => n.endsWith('.json'))
      } catch {
        return
      }
      for (const name of names) {
        const file = join(inbox, name)
        try {
          const req = JSON.parse(readFileSync(file, 'utf8')) as Partial<AdoptRequest>
          if (typeof req.itemId !== 'string' || typeof req.projectId !== 'string') throw new Error('malformed adoption request')
          await inner.adopt(req.itemId, req.projectId, typeof req.origin === 'string' ? req.origin : undefined)
          logger.info(`adopted ${req.itemId} (project ${req.projectId}${req.origin ? ` on ${req.origin}` : ''})`)
        } catch (e) {
          logger.error(`adopting from ${name} failed: ${e instanceof Error ? e.message : String(e)}`)
        }
        rmSync(file, { force: true })
      }
    } finally {
      draining = false
    }
  }

  const orchestrator: Orchestrator = {
    ...inner,
    async run(signal) {
      if (shared && domain) {
        await shared.start()
        // In the background: a slow or broken domain must not delay the work.
        void checkPreviewDomain({
          domain: domain.domain,
          tunnelId: readTunnelId(domain.credentialsFile),
          router,
          log: logger,
          logFile,
          signal: AbortSignal.any([signal, checking.signal]),
          ...(opts.fetch ? { fetch: opts.fetch } : {}),
        })
      }
      await drainInbox()
      const timer = setInterval(() => void drainInbox(), 2000)
      try {
        await inner.run(signal)
      } finally {
        clearInterval(timer)
      }
    },
  }

  return {
    orchestrator,
    abortAgents: () => agent.abortAll(),
    async cloneRepos(say, signal) {
      const stop = () => clones.stop()
      if (signal.aborted) stop()
      else signal.addEventListener('abort', stop, { once: true })
      await clones.ensureAll(say)
    },
    async close() {
      agent.abortAll()
      checking.abort()
      await shared?.close()
      // Bounded: a git call that stop() does not reach must not hold up the exit.
      clones.stop()
      await Promise.race([clones.idle(), new Promise((r) => setTimeout(r, 5000).unref())])
      await tools.close().catch(() => {})
      await browser.close().catch(() => {})
      await clients.close().catch(() => {})
      state.save()
    },
  }
}
