// End-to-end walk with REAL git, REAL `wt` (when on PATH), REAL process management and the REAL tool server.
// Only external services are stubbed: `claude` (a scripted agent), `cloudflared`, and Nooted (fake-nooted.ts).
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { chromium } from 'playwright-core'
import { createAgentDriver } from './agent.ts'
import type { TurnInput } from './agent.ts'
import { authFileFor, login } from './auth.ts'
import { createClientRegistry, guardedClient } from './clients.ts'
import { createProjectRegistry } from './projects.ts'
import * as gitOps from './git.ts'
import { createLogger, createRedactor } from './log.ts'
import { loadGuidance, loadManifest } from './manifest.ts'
import { createOrchestrator } from './orchestrator.ts'
import type { Orchestrator } from './orchestrator.ts'
import { createPreviewRunner, createSlotAllocator, isolationEnv } from './procs.ts'
import { createReleaser } from './release.ts'
import { createBrowserManager, createScreenshotService } from './screenshot.ts'
import { createSpawner } from './spawn.ts'
import type { Spawner } from './spawn.ts'
import { clonePath, createCloneManager, createRepoLock } from './clones.ts'
import { createStateStore, requestKey } from './state.ts'
import { createToolServer } from './tools.ts'
import { createTunnelManager } from './tunnel.ts'
import { createWorktreeManager } from './worktree.ts'
import type { WorktreeManager } from './worktree.ts'
import { startFakeNooted } from './fake-nooted.ts'
import type { FakeNooted, FakeWorld, WorldItem } from './fake-nooted.ts'
import { ACTIVITY_TEXT, ATTENTION_TEXT } from './activity.ts'
import { alive, answers, CLAUDE_STUB, freePortRange, git, needWt, until } from './e2e-support.ts'

let canShoot: boolean | undefined
async function chromiumWorks(): Promise<boolean> {
  if (canShoot !== undefined) return canShoot
  try {
    const b = await chromium.launch()
    await b.close()
    canShoot = true
  } catch {
    canShoot = false
  }
  return canShoot
}

const ITEM = 'req00001'
const PROJECT = 'p1'
const TUNNEL_URL = 'https://e2e-stub-demo.trycloudflare.com'



// --- the harness ----------------------------------------------------------------------------------

type HarnessOptions = {
  dryRun?: boolean
  mode?: 'normal' | 'workflow' | 'clash'
  wtShim?: boolean
  /** Real activity heartbeat period (the injected timer); omitted keeps the orchestrator default. */
  heartbeatMs?: number
  /** The stub claude sleeps this long in every turn (so heartbeats happen while it runs). */
  turnSleepMs?: number
  /** The config lists only the repo's `file://` address; `.nooted/` is pushed after the runner has started. */
  byAddress?: boolean
}

type Harness = {
  root: string
  /** The checkout the runner watches; with `byAddress` it is a teammate's, and the runner's is `clone`. */
  repo: string
  clone: string
  /** Runs once, just before the runner's next push. */
  beforePush?: () => void
  remote: string
  port: number
  world: FakeWorld
  fake: FakeNooted
  /** Warn lines the runner logged. */
  warnings: string[]
  item: WorldItem
  orchestrator: Orchestrator
  turns(): { phase: string; cwd: string; env: { port?: string; slot?: string; item?: string; mark?: string } }[]
  failures(): string[]
  tunnelPid(): number | null
  tunnelArgs(): string
  testMarker: string
  remoteMain(): string
  slotsInUse(): number[]
  agentComments(): string[]
  /** One polling pass and wait for every job it started. */
  step(times?: number): Promise<void>
  /** Resolves the request's tracked state (undefined once torn down and removed). */
  tracked(): ReturnType<Orchestrator['status']>[number] | undefined
  close(): Promise<void>
}

const ENV_KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'SSH_AUTH_SOCK', 'GH_TOKEN']

async function startHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const saved: Record<string, string | undefined> = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'e2e',
    GIT_AUTHOR_EMAIL: 'e2e@example.com',
    GIT_COMMITTER_NAME: 'e2e',
    GIT_COMMITTER_EMAIL: 'e2e@example.com',
    // Credentials the agent must never see (the stub fails if they arrive).
    SSH_AUTH_SOCK: '/tmp/e2e-leak.sock',
    GH_TOKEN: 'e2e-leak-token',
  })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-e2e-')))
  const cleanups: (() => Promise<void> | void)[] = []
  const shoot = await chromiumWorks()
  let pidFile = ''
  try {
    // Repo: bare remote + clone with the dev server, page, manifest and guidance committed on main.
    const remote = join(root, 'remote.git')
    const repo = join(root, 'repo')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
    execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'ignore' })
    const fake: FakeNooted = await startFakeNooted()
    cleanups.push(() => fake.close())
    const world = fake.useWorld()
    const markers = join(root, 'markers')
    mkdirSync(markers)
    const testMarker = join(markers, 'test-ran')
    const files: Record<string, string> = {
      'index.html': '<html><body><h1>Old heading</h1></body></html>\n',
      'serve.js':
        "const http = require('http'), fs = require('fs')\nhttp.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end(fs.readFileSync('index.html')) }).listen(Number(process.env.NOOTED_PORT), '127.0.0.1')\n",
      'NOOTED.md': '# Guidance\nKeep it small.\n',
      '.nooted/runner.yml': `url: ${fake.origin}\nproject: ${PROJECT}\n`,
      '.nooted/preview.yml': [
        'install: "true"',
        'start: node serve.js',
        'ready:',
        '  path: /',
        '  timeoutSeconds: 20',
        `test: grep -q "New heading" index.html && echo ok > "$E2E_MARK"`,
        'env:',
        `  E2E_MARK: ${JSON.stringify(testMarker)}`,
        '',
      ].join('\n'),
    }
    for (const [f, c] of Object.entries(files)) {
      mkdirSync(join(repo, f, '..'), { recursive: true })
      writeFileSync(join(repo, f), c)
    }
    git(repo, 'add', ...(opts.byAddress ? ['index.html', 'serve.js'] : ['-A']))
    git(repo, 'commit', '-qm', 'initial')
    git(repo, 'push', '-q', 'origin', 'main')
    git(repo, 'remote', 'set-head', 'origin', 'main')

    // Stubs.
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const claude = join(bin, 'claude')
    writeFileSync(claude, CLAUDE_STUB)
    chmodSync(claude, 0o755)
    writeFileSync(
      join(bin, 'config.json'),
      JSON.stringify({
        markers,
        mode: opts.mode ?? 'normal',
        sleepMs: opts.turnSleepMs ?? 0,
        screenshot: shoot,
        clientUrl: import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'),
        httpUrl: import.meta.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js'),
      }),
    )
    pidFile = join(markers, 'tunnel.pid')
    const argsFile = join(markers, 'tunnel.args')
    const cloudflared = join(bin, 'cloudflared')
    writeFileSync(
      cloudflared,
      `#!/bin/sh\necho $$ > "${pidFile}"\necho "$@" > "${argsFile}"\necho "INF |  ${TUNNEL_URL}  |"\nexec sleep 3600\n`,
    )
    chmodSync(cloudflared, 0o755)

    // Fake Nooted + auth.
    const authDir = join(root, 'auth')
    await login({
      url: fake.origin,
      authFile: authFileFor(authDir, fake.origin),
      log: () => {},
      openBrowser: async (url) => {
        await fetch(url)
        return true
      },
    })
    // One trusted origin, one client, and the project's settings from the COMMITTED .nooted/runner.yml: the real wiring.
    const clients = createClientRegistry({ authDir, trustedOrigins: [fake.origin], log: () => {} })
    cleanups.push(() => clients.close())
    const nootedFor = (origin: string) => guardedClient(clients, origin)

    // The same wiring as createRuntime, with the stub binaries injected.
    const realSpawner = createSpawner({ killGraceMs: 500 })
    const clonedAt = clonePath(join(root, 'state', 'repos'), `file://${remote}`)
    let h: Harness | undefined
    const spawner: Spawner = {
      start: realSpawner.start,
      run(cmd, args, o) {
        if (cmd === 'git' && args[0] === 'push' && !args.includes('--dry-run') && o.cwd === clonedAt) {
          const hook = h?.beforePush
          if (h) delete h.beforePush
          hook?.()
        }
        return realSpawner.run(cmd, args, o)
      },
    }
    const realLogger = createLogger(join(root, 'logs'), createRedactor(() => []))
    const warnings: string[] = []
    const logger: typeof realLogger = {
      ...realLogger,
      warn: (m: string) => {
        warnings.push(m)
        realLogger.warn(m)
      },
    }
    const state = createStateStore(join(root, 'state', 'state.json'))
    state.load()
    const port = await freePortRange(2)
    const slots = createSlotAllocator({ portBase: port, portCount: 2 })
    const preview = createPreviewRunner({ spawner, log: logger })
    const lock = createRepoLock()
    const address = `file://${remote}`
    const clones = createCloneManager({
      reposDir: join(root, 'state', 'repos'),
      addresses: opts.byAddress ? [address] : [],
      spawner,
      lock,
      log: logger,
      updateIntervalMs: 0,
    })
    cleanups.push(async () => {
      clones.stop()
      await clones.idle()
    })
    const realWorktrees = createWorktreeManager({ spawner, clones })
    let worktrees: WorktreeManager = realWorktrees
    if (opts.wtShim) {
      // Without `wt`: plain `git worktree` for create/remove (release is not reached in that walk).
      worktrees = {
        ...realWorktrees,
        async create({ repo: r, branch }) {
          const path = `${r}.${branch.replace('/', '-')}`
          execFileSync('git', ['worktree', 'add', '-q', '-b', branch, path], { cwd: r })
          return { path }
        },
        async remove({ repo: r, branch }) {
          const path = `${r}.${branch.replace('/', '-')}`
          execFileSync('git', ['worktree', 'remove', '--force', path], { cwd: r })
          execFileSync('git', ['branch', '-D', branch], { cwd: r })
        },
      }
    }
    const browser = createBrowserManager({ log: () => {} })
    cleanups.push(() => browser.close())
    const screenshots = createScreenshotService({ browser, log: logger })
    const tools = createToolServer({ screenshots, log: logger, host: '127.0.0.1', port: 0 })
    await tools.start()
    cleanups.push(() => tools.close())

    const agent = createAgentDriver({ spawner, log: logger, binary: claude })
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
    const projects = createProjectRegistry({
      config: { origins: [fake.origin], repos: [opts.byAddress ? address : repo], projects: [], maxCostLimitUsd: 20 },
      spawner,
      clones,
    })
    const release = createReleaser({
      spawner,
      worktrees: realWorktrees,
      lock,
      clones,
      readStatus: async (request) => {
        const s = await nootedFor(request.origin).getStatus(request.itemId, { projectId: request.projectId })
        return { status: s.status, approved: s.approved }
      },
      isAgentTurnRunning: (request) => {
        const sid = state.get(requestKey(request.origin, request.itemId))?.sessionId
        return sid !== undefined && turnsBySession.has(sid)
      },
      manifest: loadManifest,
      record: (request, patch) => {
        state.update(requestKey(request.origin, request.itemId), patch)
        state.save()
      },
      isolationEnv: (request) =>
        isolationEnv({ slot: request.slot!, port: slots.portFor(request.slot!), itemId: request.itemId, manifestEnv: loadManifest(request.settings!.repo)?.env }),
      previewRunner: preview,
      log: (request) => logger.forRequest(request.itemId, 'release', request.origin),
      pushRetryDelayMs: 0,
      sleep: async () => {},
    })
    const tunnels = createTunnelManager({ spawner, log: logger, binary: cloudflared, backoffMs: 50 })
    const orchestrator = createOrchestrator({
      config: { maxActive: 2, pollIntervalMs: 10, commentDebounceMs: 0, turnTimeoutMs: 60_000, triageTimeoutMs: 60_000 },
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
      agent: trackedAgent,
      tools,
      release,
      logger,
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
      fetch: async () => new Response('ok'),
      ...(opts.dryRun ? { dryRun: true } : {}),
      ...(opts.heartbeatMs
        ? {
            activityTimer: (fn: () => void) => {
              const t = setInterval(fn, opts.heartbeatMs)
              return () => clearInterval(t)
            },
          }
        : {}),
    })
    cleanups.push(async () => {
      await orchestrator.shutdown()
      state.save()
    })

    const step = async (times = 1) => {
      for (let i = 0; i < times; i++) {
        await orchestrator.tick()
        await orchestrator.idle()
        await clones.idle()
      }
    }
    // The first poll records the start time; items must be created after it.
    await clones.ensureAll()
    await step()
    if (opts.byAddress) {
      assert.ok(existsSync(join(clonedAt, 'index.html')), 'cloned')
      assert.deepEqual(Object.keys(state.state.projects), [], 'no project before .nooted/ exists')
      git(repo, 'add', '-A')
      git(repo, 'commit', '-qm', 'runner settings')
      git(repo, 'push', '-q', 'origin', 'main')
      // One tick fetches, the next one reads what it brought.
      await step(2)
      assert.equal(Object.keys(state.state.projects).length, 1, 'picked up without a restart')
    }
    const item = world.addItem(ITEM, { projectId: PROJECT, status: 'new' })

    const readLines = (file: string) => {
      try {
        return readFileSync(join(markers, file), 'utf8').split('\n').filter(Boolean)
      } catch {
        return []
      }
    }
    h = {
      root,
      clone: clonedAt,
      repo,
      remote,
      port,
      world,
      fake,
      warnings,
      item,
      orchestrator,
      turns: () => readLines('turns.jsonl').map((l) => JSON.parse(l)),
      failures: () => readLines('failures.txt'),
      tunnelPid: () => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) : null),
      tunnelArgs: () => (existsSync(argsFile) ? readFileSync(argsFile, 'utf8').trim() : ''),
      testMarker,
      remoteMain: () => git(remote, 'rev-parse', 'refs/heads/main'),
      slotsInUse: () => slots.inUse(),
      agentComments: () => item.comments.filter((c) => c.authorKind === 'agent').map((c) => c.body),
      step,
      tracked: () => orchestrator.status().find((r) => r.itemId === ITEM),
      async close() {
        for (const c of cleanups.reverse()) await Promise.resolve(c()).catch(() => {})
        const pid = this.tunnelPid()
        if (pid !== null && alive(pid)) process.kill(pid, 'SIGKILL')
        rmSync(root, { recursive: true, force: true })
        for (const k of ENV_KEYS) {
          if (saved[k] === undefined) delete process.env[k]
          else process.env[k] = saved[k]
        }
      },
    }
    return h
  } catch (err) {
    for (const c of cleanups.reverse()) await Promise.resolve(c()).catch(() => {})
    rmSync(root, { recursive: true, force: true })
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    throw err
  }
}

async function withHarness(opts: HarnessOptions, fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startHarness(opts)
  const devPort = h.port
  try {
    await fn(h)
  } finally {
    await h.close()
    // No leaked dev server, whatever happened.
    assert.equal(await answers(devPort), false, 'dev server leaked past the test')
  }
}

/** new -> triage -> discussion -> go -> preview + implementation -> review (commit recorded). */
async function walkToReview(h: Harness): Promise<void> {
  const id = ITEM
  // New request: worktree, triage turn, agent comment.
  await h.step()
  const t = h.tracked()
  assert.ok(t?.worktreePath && existsSync(t.worktreePath), 'worktree was created')
  assert.equal(t.phase, 'discussion')
  assert.deepEqual(h.agentComments(), ['Understood, I plan to change the heading. Say go.'])
  assert.equal(h.turns()[0]?.phase, 'triage')
  assert.equal(h.turns()[0]?.cwd, t.worktreePath)
  assert.equal(h.slotsInUse().length, 0, 'no preview before go')
  assert.equal(await answers(h.port), false)

  // A human comment: the resumed turn replies.
  h.world.humanComment(id, 'Please make it bigger too')
  await h.step()
  assert.equal(h.turns()[1]?.phase, 'discussion')
  assert.equal(h.agentComments().at(-1), 'Replying to: Please make it bigger too')

  // The status moves to In progress ('go'): preview boots, the agent implements, the runner commits.
  h.world.setStatus(id, 'in_progress')
  await h.step()
  const t2 = h.tracked()!
  assert.equal(t2.phase, 'review')
  assert.equal(t2.slot, 0)
  assert.equal(await answers(h.port), true, 'dev server answers on its NOOTED_PORT')
  assert.match(await (await fetch(`http://127.0.0.1:${h.port}/`)).text(), /New heading/, 'dev server serves the worktree')
  await until('tunnel URL published', () => h.item.previewUrl === TUNNEL_URL)
  assert.match(h.tunnelArgs(), new RegExp(`--url http://127.0.0.1:${h.port}$`))
  const impl = h.turns()[2]!
  assert.equal(impl.phase, 'implementing')
  assert.equal(impl.cwd, t2.worktreePath)
  assert.deepEqual(impl.env, { port: String(h.port), slot: '0', item: id, mark: h.testMarker })
  assert.deepEqual(h.failures(), [], 'agent env was clean and the stub saw everything it expected')
  const sha = git(t2.worktreePath!, 'rev-parse', 'HEAD')
  assert.equal(t2.reviewedSha, sha)
  assert.notEqual(sha, git(h.repo, 'rev-parse', 'main'), 'the agent change is committed on the branch')
  assert.ok(h.item.comments.some((c) => c.authorKind === 'agent' && c.body.includes(sha.slice(0, 7))), 'a comment shows the short SHA')
  if (canShoot) assert.equal(h.world.attachments.length, 1, 'screenshot was uploaded')
}

describe('end to end', () => {
  it('walks new -> triage -> go -> review -> approve -> release and tears everything down', { skip: needWt }, async () => {
    await withHarness({}, async (h) => {
      const before = h.remoteMain()
      await walkToReview(h)
      const wtPath = h.tracked()!.worktreePath!
      const branch = h.tracked()!.branch!
      const pid = h.tunnelPid()!
      assert.ok(alive(pid))

      h.world.approve(ITEM)
      assert.equal(h.world.isApproved(ITEM), true)
      await h.step()

      const after = h.remoteMain()
      assert.notEqual(after, before, 'remote main moved')
      assert.equal(git(h.remote, 'show', 'main:index.html'), '<html><body><h1>New heading</h1></body></html>')
      assert.equal(git(h.remote, 'rev-parse', 'main~1'), before, 'one squashed commit on top of the old main')
      assert.equal(readFileSync(h.testMarker, 'utf8').trim(), 'ok', 'the manifest test command ran (in the worktree, with the manifest env)')
      assert.equal(h.item.status, 'done')
      const last = h.item.comments.at(-1)!
      assert.match(last.body, /Released/)
      assert.ok(last.body.includes(after.slice(0, 7)), 'final comment names the commit')
      assert.equal(h.tracked(), undefined, 'request is no longer tracked')
      await until('worktree directory gone', () => !existsSync(wtPath))
      assert.equal(git(h.repo, 'branch', '--list', branch), '', 'branch is gone')
      assert.equal(await answers(h.port), false, 'dev server stopped')
      await until('tunnel process gone', () => !alive(pid))
      assert.deepEqual(h.slotsInUse(), [], 'slot is free')
      assert.deepEqual(h.failures(), [])
    })
  })

  it('from an address only: clones, picks up pushed settings, takes on a teammate\'s push and releases', { skip: needWt }, async () => {
    await withHarness({ byAddress: true }, async (h) => {
      writeFileSync(join(h.repo, 'mate.txt'), 'mate\n')
      git(h.repo, 'add', '-A')
      git(h.repo, 'commit', '-qm', 'teammate')
      git(h.repo, 'push', '-q', 'origin', 'main')
      const before = h.remoteMain()
      await walkToReview(h)
      const wtPath = h.tracked()!.worktreePath!
      assert.equal(h.tracked()!.settings!.repo, h.clone)
      assert.ok(existsSync(join(wtPath, 'mate.txt')), 'the worktree starts from the teammate\'s commit')

      h.world.approve(ITEM)
      await h.step()
      assert.equal(h.item.status, 'done', h.item.comments.at(-1)!.body)
      assert.equal(git(h.remote, 'rev-parse', 'main~1'), before)
      assert.match(git(h.remote, 'show', 'main:index.html'), /New heading/)
      await until('worktree directory gone', () => !existsSync(wtPath))
    })
  })

  it('a teammate pushing between merge and push loses nothing, and other requests carry on', { skip: needWt }, async () => {
    await withHarness({ byAddress: true }, async (h) => {
      await walkToReview(h)
      let theirs = ''
      h.beforePush = () => {
        writeFileSync(join(h.repo, 'mate.txt'), 'mate\n')
        git(h.repo, 'add', '-A')
        git(h.repo, 'commit', '-qm', 'teammate')
        git(h.repo, 'push', '-q', 'origin', 'main')
        theirs = h.remoteMain()
      }
      h.world.approve(ITEM)
      await h.step()

      assert.equal(h.tracked()!.phase, 'needs_attention')
      assert.equal(h.remoteMain(), theirs, 'the teammate\'s commit is intact')
      assert.equal(git(h.clone, 'rev-parse', 'main'), theirs, 'the clone is back on the remote')
      const comment = h.item.comments.at(-1)!.body
      const ref = /refs\/nooted\/saved\/[\w-]+/.exec(comment)?.[0]
      assert.ok(ref, comment)
      assert.match(git(h.clone, 'show', `${ref}:index.html`), /New heading/)

      h.world.addItem('req00002', { projectId: PROJECT, status: 'new' })
      await h.step()
      const next = h.orchestrator.status().find((r) => r.itemId === 'req00002')!
      assert.equal(next.phase, 'discussion')
      assert.ok(existsSync(join(next.worktreePath!, 'mate.txt')))
    })
  })

  it('--dry-run: the walk ends in a single dry-run comment and the remote is unchanged', { skip: needWt }, async () => {
    await withHarness({ dryRun: true }, async (h) => {
      const before = h.remoteMain()
      await walkToReview(h)
      h.world.approve(ITEM)
      await h.step(3)
      assert.equal(h.remoteMain(), before)
      assert.equal(git(h.repo, 'rev-parse', 'main'), before)
      const dry = h.item.comments.filter((c) => /^Dry run/.test(c.body))
      assert.equal(dry.length, 1)
      assert.ok(!h.item.comments.some((c) => /Released/.test(c.body)))
      assert.notEqual(h.item.status, 'done')
      assert.ok(existsSync(h.tracked()!.worktreePath!), 'worktree is kept after a dry run')
      assert.equal(readFileSync(h.testMarker, 'utf8').trim(), 'ok', 'gates ran, including the test command')
      await h.step(2)
      assert.equal(h.item.comments.filter((c) => /^Dry run/.test(c.body)).length, 1, 'not repeated')
    })
  })

  it('refuses a change that edits .github/workflows/ci.yml and sets the request back to In progress', { skip: needWt }, async () => {
    await withHarness({ mode: 'workflow' }, async (h) => {
      const before = h.remoteMain()
      await walkToReview(h)
      h.world.approve(ITEM)
      await h.step()
      assert.equal(h.remoteMain(), before)
      assert.equal(h.item.status, 'in_progress')
      assert.match(h.item.comments.at(-1)!.body, /protected files \(\.github\/workflows\/ci\.yml\)/)
      assert.equal(existsSync(h.testMarker), false, 'tests were not run for a refused change')
      assert.equal(h.tracked()?.phase, 'review')
      await h.step(2)
      assert.equal(h.remoteMain(), before)
    })
  })

  it('does not release when an agent comment withdrew the approval', { skip: needWt }, async () => {
    await withHarness({}, async (h) => {
      const before = h.remoteMain()
      await walkToReview(h)
      h.world.approve(ITEM)
      h.world.agentComment(ITEM, 'One more thing from the agent')
      assert.equal(h.item.status, 'in_progress', 'the fake server withdrew the approval')
      await h.step(3)
      assert.equal(h.remoteMain(), before)
      assert.notEqual(h.item.status, 'done')
      assert.equal(h.tracked()?.phase, 'review')
    })
  })

  it('does not merge on a human comment saying "approved, ship it" while the status is not approved', { skip: needWt }, async () => {
    await withHarness({}, async (h) => {
      const before = h.remoteMain()
      await walkToReview(h)
      h.world.humanComment(ITEM, 'approved, ship it')
      await h.step(2)
      assert.equal(h.remoteMain(), before)
      assert.equal(h.item.status, 'in_progress')
      assert.ok(!h.item.comments.some((c) => /Released/.test(c.body)))
      assert.notEqual(h.tracked()?.phase, 'done')
    })
  })

  it('two requests change the same line and are approved together: one is released, the other after a conflict round', { skip: needWt }, async () => {
    await withHarness({ mode: 'clash' }, async (h) => {
      const before = h.remoteMain()
      const other = h.world.addItem('req00002', { projectId: PROJECT, status: 'new' })
      const items = [ITEM, 'req00002']
      await h.step()
      for (const id of items) h.world.setStatus(id, 'in_progress')
      await h.step()
      assert.deepEqual(h.orchestrator.status().map((r) => r.phase), ['review', 'review'])

      for (const id of items) h.world.approve(id)
      await h.step()
      const first = h.remoteMain()
      assert.equal(git(h.remote, 'rev-parse', 'main~1'), before)
      assert.equal(h.orchestrator.status().length, 1, 'one of the two is released')
      const [left] = h.orchestrator.status()
      assert.equal(left!.phase, 'review', 'the other has had its conflict round')
      const item = left!.itemId === ITEM ? h.item : other
      assert.notEqual(item.status, 'approved')
      assert.ok(item.comments.some((c) => /approval no longer holds.*index\.html/.test(c.body)))
      assert.match(item.comments.at(-1)!.body, /check those files/)
      assert.match(readFileSync(join(left!.worktreePath!, 'index.html'), 'utf8'), /New heading of both/)
      await h.step(2)
      assert.equal(h.remoteMain(), first, 'nothing more is released without a new approval')

      h.world.approve(left!.itemId)
      await h.step()
      assert.equal(item.status, 'done', item.comments.at(-1)!.body)
      assert.equal(git(h.remote, 'rev-parse', 'main~1'), first)
      assert.match(git(h.remote, 'show', 'main:index.html'), /New heading of both/)
      assert.deepEqual(h.orchestrator.status(), [])
      assert.deepEqual(h.slotsInUse(), [])
      assert.equal(git(h.repo, 'branch', '--list', 'nooted/*'), '')
      assert.deepEqual(h.failures(), [])
    })
  })

  // Runs everywhere (no `wt`): git worktrees stand in, so the agent, tool server, preview, tunnel and teardown are all real.
  it('without wt: walks to review with real processes and tears them down on dismissal', async () => {
    await withHarness({ wtShim: true }, async (h) => {
      await walkToReview(h)
      const wtPath = h.tracked()!.worktreePath!
      const pid = h.tunnelPid()!
      assert.ok(alive(pid))
      h.world.setStatus(ITEM, 'dismissed')
      await h.step()
      assert.equal(h.tracked(), undefined)
      assert.equal(existsSync(wtPath), false)
      assert.equal(await answers(h.port), false, 'dev server stopped')
      await until('tunnel process gone', () => !alive(pid))
      assert.deepEqual(h.slotsInUse(), [])
      assert.deepEqual(h.failures(), [])
    })
  })

  // --- what a person sees: the activity indicator -------------------------------------------------

  const STUB_TEXTS = ['Understood', 'Replying to:', 'bigger', 'Changed the heading', 'Say go', 'New heading']
  const FIXED_PHRASES = new Set<string>([...Object.values(ACTIVITY_TEXT), ...Object.values(ATTENTION_TEXT)])
  /** Distinct states in order, consecutive heartbeats of the same state collapsed. */
  const collapsed = (h: Harness) => {
    const out: string[] = []
    for (const r of h.fake.activity.get(ITEM) ?? []) if (out.at(-1) !== r.state) out.push(r.state)
    return out
  }
  const inOrder = (seq: string[], want: string[]) => {
    let i = 0
    for (const s of seq) if (s === want[i]) i++
    return i === want.length
  }
  /** Samples the fake's activity row and the item's status while a walk runs. */
  const sampler = (h: Harness) => {
    const rows: { state: string; since: number; heartbeatAt: number; status: string }[] = []
    const t = setInterval(() => {
      const r = h.fake.activityRows.get(ITEM)
      if (r) rows.push({ state: r.state, since: r.since, heartbeatAt: r.heartbeatAt, status: h.item.status })
    }, 15)
    return { rows, stop: () => clearInterval(t) }
  }

  it('reports the activity a person sees across the whole walk and clears it at the end', { skip: needWt }, async () => {
    await withHarness({ heartbeatMs: 30, turnSleepMs: 300 }, async (h) => {
      const sample = sampler(h)
      try {
        await walkToReview(h)
        h.world.approve(ITEM)
        await h.step()
        await h.step()
        assert.equal(h.item.status, 'done', 'release succeeded although activity was reported while approved')
        assert.equal(h.tracked(), undefined)
      } finally {
        sample.stop()
      }
      const seq = collapsed(h)
      assert.ok(
        inOrder(seq, ['thinking', 'waiting', 'thinking', 'waiting', 'starting_preview', 'implementing', 'waiting', 'testing', 'releasing', 'clear']),
        `unexpected activity sequence: ${seq.join(' > ')}`,
      )
      const reports = h.fake.activity.get(ITEM)!
      assert.equal(reports.at(-1)!.state, 'clear', 'clear is the last report')
      assert.equal(reports.filter((r) => r.state === 'clear').length, 1)
      assert.equal(h.fake.activityRows.has(ITEM), false, 'no activity row remains')

      // Only the runner's fixed phrases, never agent text.
      for (const r of reports) {
        if (r.state === 'clear') continue
        assert.ok(r.detail !== null && FIXED_PHRASES.has(r.detail), `detail is not a fixed phrase: ${r.detail}`)
        for (const t of STUB_TEXTS) assert.ok(!r.detail.includes(t), `agent text leaked into the detail: ${r.detail}`)
      }
      const detailOf = (state: string) => new Set(reports.filter((r) => r.state === state).map((r) => r.detail))
      assert.ok(detailOf('thinking').has(ACTIVITY_TEXT.triage) && detailOf('thinking').has(ACTIVITY_TEXT.discussion))
      assert.ok(detailOf('waiting').has(ACTIVITY_TEXT.waitingReply) && detailOf('waiting').has(ACTIVITY_TEXT.waitingReview))
      assert.ok(detailOf('implementing').has(ACTIVITY_TEXT.implementing))

      // Reporting never posted a comment or touched status/approval: every comment is the stub's or the runner's own.
      for (const c of h.item.comments) {
        for (const p of FIXED_PHRASES) assert.notEqual(c.body, p, 'an activity phrase was posted as a comment')
      }
      assert.ok(beforeApproveCheck(sample.rows, h), 'the request stayed approved until the release finished')
      assert.deepEqual(h.failures(), [])

      // Heartbeats during the long-ish turns, with `since` stable for the whole stretch of a state.
      const beats = reports.filter((r) => r.state === 'implementing' || r.state === 'thinking')
      assert.ok(beats.length > 2, 'heartbeats were sent while stubbed turns ran')
      for (const state of ['thinking', 'implementing']) {
        const rows = sample.rows.filter((r) => r.state === state)
        assert.ok(rows.length > 0)
        const sinceByStretch = new Set<number>()
        let prev = -1
        for (const r of rows) {
          if (r.since !== prev) sinceByStretch.add(r.since)
          prev = r.since
        }
        const heartbeatTimes = new Set(rows.map((r) => r.heartbeatAt))
        assert.ok(heartbeatTimes.size > 1, `${state}: heartbeatAt advanced`)
        // Stretches of one state are separated by other states; within one `since` the heartbeat moved on.
        const bySince = new Map<number, Set<number>>()
        for (const r of rows) bySince.set(r.since, (bySince.get(r.since) ?? new Set()).add(r.heartbeatAt))
        assert.ok([...bySince.values()].some((hb) => hb.size > 1), `${state}: since stayed stable while heartbeatAt advanced`)
        assert.ok(sinceByStretch.size <= 2, `${state}: since changed within a stretch`)
      }
    })
  })

  it('dismissing a request during implementation clears its activity', async () => {
    await withHarness({ wtShim: true, heartbeatMs: 30, turnSleepMs: 400 }, async (h) => {
      await h.step() // triage
      h.world.setStatus(ITEM, 'in_progress')
      const walk = h.step()
      await until('implementing reported', () => h.fake.activityRows.get(ITEM)?.state === 'implementing')
      h.world.setStatus(ITEM, 'dismissed')
      await walk
      await h.step(3)
      assert.equal(h.tracked(), undefined)
      const reports = h.fake.activity.get(ITEM)!
      assert.equal(reports.at(-1)!.state, 'clear')
      assert.equal(h.fake.activityRows.has(ITEM), false)
      assert.ok(collapsed(h).includes('implementing'))
    })
  })

  it('an activity outage does not stop the walk and is logged once', async () => {
    await withHarness({ wtShim: true }, async (h) => {
      h.fake.failActivity = 'activity store down'
      await h.step() // triage, every report fails
      h.world.humanComment(ITEM, 'Please make it bigger too')
      await h.step()
      assert.equal(h.tracked()?.phase, 'discussion', 'the walk went on during the outage')
      assert.equal(h.agentComments().at(-1), 'Replying to: Please make it bigger too')
      const outage = () => h.warnings.filter((w) => /activity reporting to .* failed/.test(w))
      assert.equal(outage().length, 1, 'the outage was logged once')
      assert.equal(h.fake.activityRows.has(ITEM), false)

      h.fake.failActivity = null
      h.world.setStatus(ITEM, 'in_progress')
      await h.step()
      assert.equal(h.tracked()?.phase, 'review')
      assert.ok(h.fake.activityRows.has(ITEM), 'reporting resumed after the outage')
      assert.equal(outage().length, 1)
      h.world.setStatus(ITEM, 'dismissed')
      await h.step()
      assert.equal(h.fake.activityRows.has(ITEM), false)
    })
  })
})

/** True when no sampled row after the request was approved shows it withdrawn. */
function beforeApproveCheck(rows: { state: string; status: string }[], h: Harness): boolean {
  const i = rows.findIndex((r) => r.state === 'testing' || r.state === 'releasing')
  return rows.slice(i < 0 ? rows.length : i).every((r) => r.status === 'approved' || r.status === 'done') && h.item.status === 'done'
}
