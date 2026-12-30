// End-to-end walks with SEVERAL Nooted origins and SEVERAL repos, each with a committed `.nooted/runner.yml`.
// Real git, real `wt` (when on PATH), real processes, real tool server, real client registry (per-origin auth
// files) and real project registry. Only `claude`, `cloudflared` and Nooted (fake-nooted.ts) are stubs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { createAgentDriver } from './agent.ts'
import type { TurnInput } from './agent.ts'
import { adoptLegacyAuth, authFileFor, login } from './auth.ts'
import { createClientRegistry, guardedClient } from './clients.ts'
import { legacyOriginOf, trustedOrigins } from './config.ts'
import type { Config } from './config.ts'
import { alive, answers, CLAUDE_STUB, freePortRange, git, needWt, until } from './e2e-support.ts'
import { startFakeNooted } from './fake-nooted.ts'
import type { FakeNooted, FakeWorld, WorldItem } from './fake-nooted.ts'
import * as gitOps from './git.ts'
import { createLogger, createRedactor } from './log.ts'
import { loadGuidance, loadManifest } from './manifest.ts'
import { createOrchestrator } from './orchestrator.ts'
import type { Orchestrator } from './orchestrator.ts'
import { createPreviewRunner, createSlotAllocator, isolationEnv } from './procs.ts'
import { createProjectRegistry } from './projects.ts'
import { createReleaser } from './release.ts'
import { createBrowserManager, createScreenshotService } from './screenshot.ts'
import { createSpawner } from './spawn.ts'
import { createStateStore, projectKey, requestKey } from './state.ts'
import type { TrackedRequest } from './state.ts'
import { createToolServer } from './tools.ts'
import { createPreviewRouter } from './router.ts'
import { createNamedTunnelManager, createTunnelManager } from './tunnel.ts'
import type { SharedTunnelManager } from './tunnel.ts'
import { createWorktreeManager } from './worktree.ts'
import type { WorktreeManager } from './worktree.ts'

const ITEM = 'req00001'
const PROJECT = 'p1'
const ENV_KEYS = ['GIT_CONFIG_GLOBAL', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'SSH_AUTH_SOCK', 'GH_TOKEN']

type SiteSpec = {
  name: string
  /** Index into the fake Nooted instances the repo's committed runner.yml points at. */
  fake: number
  /** Extra keys appended to the committed `.nooted/runner.yml`. */
  yml?: string
  /** No committed runner.yml at all (legacy: the global `projects` entry configures the repo). */
  noYml?: boolean
  /** Rename `origin` to this after the first push (the committed file says `remote: <name>`). */
  remoteName?: string
}

type Site = {
  name: string
  fake: FakeNooted
  world: FakeWorld
  repo: string
  remote: string
  remoteName: string
  testMarker: string
  /** The item created by `add()`. */
  items: Map<string, WorldItem>
}

type Options = {
  sites: SiteSpec[]
  /** How many fake Nooted instances to start (default: one per distinct `fake` index used). */
  fakes?: number
  /** Indexes of the fakes listed in `origins` (and logged in to). Default: all. */
  trusted?: number[]
  /** Indexes of trusted fakes that are NOT logged in to at start. */
  noLogin?: number[]
  maxCostLimitUsd?: number
  costUsd?: number
  /** Legacy config shape: `url` + `projects[]` for site 0, `auth.json` and a version 1 state file. */
  legacy?: boolean
  wtShim?: boolean
  /** Previews on this domain through one shared (stub) tunnel and the real router. */
  previewDomain?: string
  /** Start `orchestrator.run()` in the background instead of stepping by hand. */
  run?: boolean
}

type Harness = Awaited<ReturnType<typeof startMulti>>

async function startMulti(opts: Options) {
  const saved: Record<string, string | undefined> = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))
  Object.assign(process.env, {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_NAME: 'e2e',
    GIT_AUTHOR_EMAIL: 'e2e@example.com',
    GIT_COMMITTER_NAME: 'e2e',
    GIT_COMMITTER_EMAIL: 'e2e@example.com',
    SSH_AUTH_SOCK: '/tmp/e2e-leak.sock',
    GH_TOKEN: 'e2e-leak-token',
  })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'runner-e2e-multi-')))
  const cleanups: (() => Promise<void> | void)[] = []
  try {
    const fakeCount = opts.fakes ?? Math.max(...opts.sites.map((s) => s.fake)) + 1
    const fakes: FakeNooted[] = []
    for (let i = 0; i < fakeCount; i++) {
      const f = await startFakeNooted()
      cleanups.push(() => f.close())
      f.useWorld()
      fakes.push(f)
    }
    const trusted = opts.trusted ?? fakes.map((_, i) => i)
    const markers = join(root, 'markers')
    mkdirSync(markers)

    // --- repos -------------------------------------------------------------------------------------
    const sites: Site[] = []
    for (const spec of opts.sites) {
      const fake = fakes[spec.fake]!
      const remote = join(root, `${spec.name}.git`)
      const repo = join(root, spec.name)
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
      execFileSync('git', ['clone', '-q', remote, repo], { stdio: 'ignore' })
      const testMarker = join(markers, `test-ran-${spec.name}`)
      const files: Record<string, string> = {
        'index.html': `<html><body><h1>Old heading ${spec.name}</h1></body></html>\n`,
        'serve.js':
          "const http = require('http'), fs = require('fs')\nhttp.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.setHeader('x-preview-host', process.env.NOOTED_PREVIEW_HOST || 'none'); s.end(fs.readFileSync('index.html')) }).listen(Number(process.env.NOOTED_PORT), '127.0.0.1')\n",
        'NOOTED.md': `# Guidance\nKeep it small (${spec.name}).\n`,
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
      if (!spec.noYml) {
        files['.nooted/runner.yml'] = `url: ${fake.origin}\nproject: ${PROJECT}\n${spec.remoteName ? `remote: ${spec.remoteName}\n` : ''}${spec.yml ?? ''}`
      }
      for (const [f, c] of Object.entries(files)) {
        mkdirSync(join(repo, f, '..'), { recursive: true })
        writeFileSync(join(repo, f), c)
      }
      git(repo, 'add', '-A')
      git(repo, 'commit', '-qm', 'initial')
      git(repo, 'push', '-q', 'origin', 'main')
      git(repo, 'remote', 'set-head', 'origin', 'main')
      if (spec.remoteName) git(repo, 'remote', 'rename', 'origin', spec.remoteName)
      sites.push({ name: spec.name, fake, world: fake.world!, repo, remote, remoteName: spec.remoteName ?? 'origin', testMarker, items: new Map() })
    }

    // --- stubs -------------------------------------------------------------------------------------
    const bin = join(root, 'bin')
    mkdirSync(bin)
    const claude = join(bin, 'claude')
    writeFileSync(claude, CLAUDE_STUB)
    chmodSync(claude, 0o755)
    writeFileSync(
      join(bin, 'config.json'),
      JSON.stringify({
        markers,
        mode: 'normal',
        screenshot: false,
        costUsd: opts.costUsd ?? 0.05,
        clientUrl: import.meta.resolve('@modelcontextprotocol/sdk/client/index.js'),
        httpUrl: import.meta.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js'),
      }),
    )
    // One tunnel per dev-server port, each with its own URL and pid file.
    const cloudflared = join(bin, 'cloudflared')
    writeFileSync(
      cloudflared,
      [
        '#!/bin/sh',
        'for last; do :; done',
        'port="${last##*:}"',
        `echo $$ > "${markers}/tunnel-$port.pid"`,
        'echo "INF |  https://e2e-stub-p$port.trycloudflare.com  |"',
        'exec sleep 3600',
        '',
      ].join('\n'),
    )
    chmodSync(cloudflared, 0o755)

    // --- config, auth, state -------------------------------------------------------------------------
    const cfgDir = join(root, 'cfg')
    const authDir = join(cfgDir, 'auth')
    const legacyAuthFile = join(cfgDir, 'auth.json')
    mkdirSync(cfgDir)
    const portCount = 4
    const port = await freePortRange(portCount)
    const config: Config = opts.legacy
      ? ({
          url: fakes[0]!.origin,
          repos: [],
          origins: [],
          projects: [{ id: PROJECT, repo: sites[0]!.repo, remote: 'origin' }],
          maxCostLimitUsd: opts.maxCostLimitUsd ?? 20,
        } as unknown as Config)
      : ({
          repos: sites.map((s) => s.repo),
          origins: trusted.map((i) => fakes[i]!.origin),
          projects: [],
          maxCostLimitUsd: opts.maxCostLimitUsd ?? 20,
        } as unknown as Config)
    const trustList = trustedOrigins(config)
    const doLogin = async (origin: string, authFile: string) =>
      login({
        url: origin,
        authFile,
        log: () => {},
        openBrowser: async (url) => {
          await fetch(url)
          return true
        },
      })
    const stateFile = join(root, 'state', 'state.json')
    const legacy: { authLog: string[]; v1Backup: string } = { authLog: [], v1Backup: `${stateFile}.v1.bak` }
    if (opts.legacy) {
      await doLogin(fakes[0]!.origin, legacyAuthFile)
      adoptLegacyAuth({ legacyFile: legacyAuthFile, authDir, legacyOrigin: config.url, trustedOrigins: trustList, log: (m) => legacy.authLog.push(m) })
      mkdirSync(join(root, 'state'))
      writeFileSync(
        stateFile,
        JSON.stringify({
          version: 1,
          projects: { [PROJECT]: { watermark: null, startedAt: Date.now() - 1000 } },
          requests: {
            old0001: {
              itemId: 'old0001',
              projectId: PROJECT,
              phase: 'done',
              branch: null,
              worktreePath: null,
              sessionId: '00000000-0000-4000-8000-000000000001',
              slot: null,
              previewUrl: null,
              reviewedSha: null,
              handledCommentAt: 0,
              costUsd: 0,
              lastError: null,
              attentionReason: null,
              createdAt: 1,
              updatedAt: 1,
            },
          },
        }),
      )
    } else {
      for (const i of trusted) if (!(opts.noLogin ?? []).includes(i)) await doLogin(fakes[i]!.origin, authFileFor(authDir, fakes[i]!.origin))
    }
    const clients = createClientRegistry({ authDir, trustedOrigins: trustList, log: () => {} })
    cleanups.push(() => clients.close())
    const nootedFor = (origin: string) => guardedClient(clients, origin)

    const spawner = createSpawner({ killGraceMs: 500 })
    const logger = createLogger(join(root, 'logs'), createRedactor(() => []))
    const state = createStateStore(stateFile, Date.now, { legacyOrigin: legacyOriginOf(config) })
    state.load()
    const migratedKeys = Object.keys(state.state.requests)
    const slots = createSlotAllocator({ portBase: port, portCount })
    const preview = createPreviewRunner({ spawner, log: logger })
    const realWorktrees = createWorktreeManager({ spawner })
    let worktrees: WorktreeManager = realWorktrees
    if (opts.wtShim) {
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
    const skipLog: string[] = []
    const projects = createProjectRegistry({ config, spawner, log: { write: (c) => void skipLog.push(c) } })
    const release = createReleaser({
      spawner,
      record: (request, patch) => {
        state.update(requestKey(request.origin, request.itemId), patch)
        state.save()
      },
      worktrees: realWorktrees,
      readStatus: async (request) => {
        const s = await nootedFor(request.origin).getStatus(request.itemId, { projectId: request.projectId })
        return { status: s.status, approved: s.approved }
      },
      isAgentTurnRunning: (request) => {
        const sid = state.get(requestKey(request.origin, request.itemId))?.sessionId
        return sid !== undefined && turnsBySession.has(sid)
      },
      manifest: loadManifest,
      isolationEnv: (request) =>
        isolationEnv({
          slot: request.slot!,
          port: slots.portFor(request.slot!),
          itemId: request.itemId,
          manifestEnv: loadManifest(request.settings!.repo)?.env,
        }),
      previewRunner: preview,
      log: (request) => logger.forRequest(request.itemId, 'release', request.origin),
      pushRetryDelayMs: 0,
      sleep: async () => {},
    })
    const router = createPreviewRouter()
    const sharedPidFile = join(markers, 'shared-tunnel.pids')
    let shared: SharedTunnelManager | null = null
    if (opts.previewDomain) {
      const binary = join(bin, 'cloudflared-named')
      writeFileSync(binary, `#!/bin/sh\necho $$ >> "${sharedPidFile}"\nexec sleep 3600\n`)
      chmodSync(binary, 0o755)
      shared = createNamedTunnelManager({
        spawner,
        log: logger,
        router,
        tunnelId: '0b5c6f2a-1d3e-4a7b-9c8d-2e4f6a8b0c1d',
        credentialsFile: join(root, 'tunnel.json'),
        configFile: join(root, 'state', 'cloudflared.yml'),
        logSink: { write() {} },
        logFile: join(root, 'logs', 'tunnel.log'),
        binary,
      })
      cleanups.push(() => shared!.close())
    }
    const tunnels = shared ?? createTunnelManager({ spawner, log: logger, binary: cloudflared, backoffMs: 50 })
    /** What a visitor of a public address gets: the request the tunnel would hand to the router. */
    const visit = (url: string) =>
      new Promise<{ status: number; body: string; previewHost: string }>((resolve, reject) => {
        const { host, pathname } = new URL(url)
        httpRequest({ host: '127.0.0.1', port: router.port(), path: pathname, headers: { host }, agent: false }, (res) => {
          let body = ''
          res.on('data', (c) => (body += c))
          res.on('end', () => resolve({ status: res.statusCode!, body, previewHost: String(res.headers['x-preview-host'] ?? '') }))
        })
          .on('error', reject)
          .end()
      })
    const orchestrator: Orchestrator = createOrchestrator({
      config: { maxActive: 4, pollIntervalMs: 10, commentDebounceMs: 0, turnTimeoutMs: 60_000, triageTimeoutMs: 60_000 },
      state,
      nootedFor,
      originStatus: (origin) => clients.status(origin),
      projects,
      worktrees,
      git: { snapshotCommit: (o) => gitOps.snapshotCommit(spawner, o), saveWork: (o) => gitOps.saveWork(spawner, o) },
      loadManifest,
      loadGuidance,
      slots,
      preview,
      tunnels,
      ...(opts.previewDomain ? { previewDomain: opts.previewDomain } : {}),
      agent: trackedAgent,
      tools,
      release,
      logger,
      sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 20))),
      fetch: async () => new Response('ok'),
    })
    const abort = new AbortController()
    let runPromise: Promise<void> | null = null
    let runError: unknown = null
    cleanups.push(async () => {
      abort.abort()
      await runPromise?.catch(() => {})
      await orchestrator.shutdown()
      state.save()
    })

    // The first poll records each project's start time; items must be created after it.
    await orchestrator.tick()
    await orchestrator.idle()

    const readLines = (file: string) => {
      try {
        return readFileSync(join(markers, file), 'utf8').split('\n').filter(Boolean)
      } catch {
        return []
      }
    }
    const h = {
      root,
      port,
      portCount,
      fakes,
      sites,
      config,
      state,
      slots,
      orchestrator,
      skipLog,
      legacy,
      migratedKeys,
      authDir,
      legacyAuthFile,
      visit,
      sharedTunnelPids: () => readLines('shared-tunnel.pids').map(Number),
      get runError() {
        return runError
      },
      turns: (): { phase: string; cwd: string; env: { port?: string; slot?: string; item?: string; mark?: string } }[] =>
        readLines('turns.jsonl').map((l) => JSON.parse(l)),
      failures: () => readLines('failures.txt'),
      tunnelPid: (p: number): number | null => {
        const f = join(markers, `tunnel-${p}.pid`)
        return existsSync(f) ? Number(readFileSync(f, 'utf8').trim()) : null
      },
      /** Starts `orchestrator.run()` in the background (the real loop). */
      startRun() {
        runPromise = orchestrator.run(abort.signal).catch((e) => {
          runError = e
        })
      },
      isRunning: () => runPromise !== null,
      async step(times = 1) {
        for (let i = 0; i < times; i++) {
          await orchestrator.tick()
          await orchestrator.idle()
        }
      },
      /** Steps by hand (or, when `run()` is going, just polls) until cond holds. */
      async waitFor(what: string, cond: () => boolean | Promise<boolean>, ms = 90_000): Promise<void> {
        if (runPromise) return until(what, cond, ms)
        const end = Date.now() + ms
        while (!(await cond())) {
          if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`)
          await h.step()
        }
      },
      add(site: Site, itemId = ITEM): WorldItem {
        const it = site.world.addItem(itemId, { projectId: PROJECT, status: 'new' })
        site.items.set(itemId, it)
        return it
      },
      tracked: (site: Site, itemId = ITEM): TrackedRequest | undefined => state.get(requestKey(site.fake.origin, itemId)),
      remoteMain: (site: Site) => git(site.remote, 'rev-parse', 'refs/heads/main'),
      agentComments: (site: Site, itemId = ITEM) => site.world.items.get(itemId)!.comments.filter((c) => c.authorKind === 'agent').map((c) => c.body),
      devPorts: () => [...Array(portCount).keys()].map((i) => port + i),
      async close() {
        for (const c of cleanups.reverse()) await Promise.resolve(c()).catch(() => {})
        for (let i = 0; i < portCount; i++) {
          const pid = h.tunnelPid(port + i)
          if (pid !== null && alive(pid)) process.kill(pid, 'SIGKILL')
        }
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

async function withMulti(opts: Options, fn: (h: Harness) => Promise<void>): Promise<void> {
  const h = await startMulti(opts)
  const ports = h.devPorts()
  try {
    await fn(h)
  } finally {
    await h.close()
    for (const p of ports) assert.equal(await answers(p), false, `dev server on port ${p} leaked past the test`)
  }
}

type SiteRef = Harness['sites'][number]

const tunnelUrl = (port: number) => `https://e2e-stub-p${port}.trycloudflare.com`

/** new -> triage -> discussion -> go -> preview + implementation -> review, for the given sites together. */
async function walkToReview(h: Harness, sites: SiteRef[], itemId = ITEM): Promise<void> {
  for (const s of sites) if (!s.items.has(itemId)) h.add(s, itemId)
  // Triage.
  await h.waitFor('triage comments', () => sites.every((s) => h.tracked(s, itemId)?.phase === 'discussion' && h.agentComments(s, itemId).length === 1))
  for (const s of sites) {
    const t = h.tracked(s, itemId)!
    assert.ok(t.worktreePath && existsSync(t.worktreePath), `${s.name}: worktree was created`)
    assert.ok(t.worktreePath.startsWith(s.repo), `${s.name}: worktree belongs to ITS repo`)
    assert.equal(t.origin, s.fake.origin)
    assert.deepEqual(h.agentComments(s, itemId), ['Understood, I plan to change the heading. Say go.'])
  }
  // A human comment, different per site: the resumed turn replies to it.
  for (const s of sites) s.world.humanComment(itemId, `Please make it bigger (${s.name})`)
  await h.waitFor('discussion replies', () => sites.every((s) => h.agentComments(s, itemId).at(-1) === `Replying to: Please make it bigger (${s.name})`))
  // Go.
  for (const s of sites) s.world.setStatus(itemId, 'in_progress')
  await h.waitFor('review', () => sites.every((s) => h.tracked(s, itemId)?.phase === 'review' && s.items.get(itemId)!.previewUrl !== null))
  const slotsSeen = new Set<number>()
  for (const s of sites) {
    const t = h.tracked(s, itemId)!
    assert.notEqual(t.slot, null)
    slotsSeen.add(t.slot!)
    const devPort = h.port + t.slot!
    assert.match(await (await fetch(`http://127.0.0.1:${devPort}/`)).text(), new RegExp(`New heading ${s.name}`), `${s.name}: dev server serves ITS worktree`)
    assert.equal(s.items.get(itemId)!.previewUrl, tunnelUrl(devPort), `${s.name}: its own preview URL`)
    const sha = git(t.worktreePath!, 'rev-parse', 'HEAD')
    assert.equal(t.reviewedSha, sha)
    assert.notEqual(sha, git(s.repo, 'rev-parse', 'main'))
    assert.ok(s.world.items.get(itemId)!.comments.some((c) => c.authorKind === 'agent' && c.body.includes(sha.slice(0, 7))))
    const impl = h.turns().find((x) => x.phase === 'implementing' && x.cwd === t.worktreePath)
    assert.ok(impl, `${s.name}: an implementing turn ran in its worktree`)
    assert.deepEqual(impl.env, { port: String(devPort), slot: String(t.slot), item: itemId, mark: s.testMarker })
  }
  assert.equal(slotsSeen.size, sites.length, 'every request got its own slot')
}

const headingOn = (s: SiteRef, ref = 'main') => git(s.remote, 'show', `${ref}:index.html`)

describe('end to end: several Nooted origins and repos', () => {
  it('walks one request per origin through release; the same item id never crosses; an untrusted repo is skipped', { skip: needWt }, async () => {
    await withMulti({ sites: [{ name: 'alpha', fake: 0 }, { name: 'beta', fake: 1 }, { name: 'gamma', fake: 2 }], trusted: [0, 1] }, async (h) => {
      const [alpha, beta, gamma] = h.sites as [SiteRef, SiteRef, SiteRef]
      const before = { alpha: h.remoteMain(alpha), beta: h.remoteMain(beta), gamma: h.remoteMain(gamma) }
      h.add(gamma) // a request on the untrusted origin: nobody must ever look at it
      await walkToReview(h, [alpha, beta])

      // State is keyed by origin: the same item id is two entries with their own sessions and worktrees.
      const ta = h.tracked(alpha)!
      const tb = h.tracked(beta)!
      assert.deepEqual(Object.keys(h.state.state.requests).sort(), [requestKey(alpha.fake.origin, ITEM), requestKey(beta.fake.origin, ITEM)].sort())
      assert.notEqual(ta.sessionId, tb.sessionId)
      assert.notEqual(ta.worktreePath, tb.worktreePath)
      assert.notEqual(ta.slot, tb.slot)
      assert.deepEqual(Object.keys(h.state.state.projects).sort(), [projectKey(alpha.fake.origin, PROJECT), projectKey(beta.fake.origin, PROJECT)].sort())
      // Each fake saw only its own comments and its own preview URL.
      assert.ok(alpha.world.items.get(ITEM)!.comments.every((c) => !c.body.includes('(beta)')))
      assert.ok(beta.world.items.get(ITEM)!.comments.every((c) => !c.body.includes('(alpha)')))
      for (const s of [alpha, beta]) {
        const urls = s.fake.calls.filter((c) => c.tool === 'set_preview_url').map((c) => String(c.args.url))
        assert.ok(urls.length > 0 && urls.every((u) => u === s.items.get(ITEM)!.previewUrl), `${s.name}: only its preview URL was reported`)
      }
      const pids = [h.port + ta.slot!, h.port + tb.slot!].map((p) => h.tunnelPid(p)!)
      for (const pid of pids) assert.ok(alive(pid))
      const wtPaths = [ta.worktreePath!, tb.worktreePath!]
      const devPorts = [h.port + ta.slot!, h.port + tb.slot!]

      alpha.world.approve(ITEM)
      beta.world.approve(ITEM)
      await h.waitFor('both released', () => alpha.items.get(ITEM)!.status === 'done' && beta.items.get(ITEM)!.status === 'done' && !h.tracked(alpha) && !h.tracked(beta))

      for (const s of [alpha, beta]) {
        assert.notEqual(h.remoteMain(s), before[s.name as 'alpha' | 'beta'], `${s.name}: its remote moved`)
        assert.equal(headingOn(s), `<html><body><h1>New heading ${s.name}</h1></body></html>`, `${s.name}: its own commit landed on its own remote`)
        assert.equal(git(s.remote, 'rev-parse', 'main~1'), before[s.name as 'alpha' | 'beta'])
        assert.equal(readFileSync(s.testMarker, 'utf8').trim(), 'ok', `${s.name}: its test command ran`)
        const last = s.world.items.get(ITEM)!.comments.at(-1)!
        assert.match(last.body, /Released/)
        assert.ok(last.body.includes(h.remoteMain(s).slice(0, 7)), `${s.name}: the final comment names its own commit`)
      }
      for (const p of wtPaths) await until('worktree directory gone', () => !existsSync(p))
      for (const pid of pids) await until('tunnel process gone', () => !alive(pid))
      for (const p of devPorts) assert.equal(await answers(p), false, 'dev server stopped')
      assert.deepEqual(h.slots.inUse(), [])
      assert.deepEqual(h.failures(), [])

      // The untrusted repo: skipped with the precise message, never touched, never contacted.
      assert.ok(h.skipLog.some((l) => l.includes(gamma.repo) && l.includes('not in `origins`')), `skip message was logged: ${h.skipLog.join('|')}`)
      assert.equal(h.remoteMain(gamma), before.gamma)
      assert.equal(gamma.fake.calls.length, 0, 'the untrusted Nooted was never called')
      assert.equal(gamma.fake.tokenRequests.length, 0)
      assert.equal(gamma.items.get(ITEM)!.comments.length, 0)
      assert.equal(gamma.items.get(ITEM)!.status, 'new')
      assert.ok(!h.state.list().some((r) => r.origin === gamma.fake.origin))
    })
  })

  it('an origin that needs login does not stop the other; its pending work proceeds after login is restored; run() stays up', { skip: needWt }, async () => {
    await withMulti({ sites: [{ name: 'alpha', fake: 0 }, { name: 'beta', fake: 1 }] }, async (h) => {
      const [alpha, beta] = h.sites as [SiteRef, SiteRef]
      // beta's sign-in is dead: its refresh fails and its access tokens are gone.
      beta.fake.failRefresh = true
      beta.fake.revokeAccessTokens()
      const betaCallsBefore = beta.fake.calls.length
      h.startRun()
      h.add(alpha)
      h.add(beta)
      await walkToReview(h, [alpha])
      alpha.world.approve(ITEM)
      await h.waitFor('alpha released', () => alpha.items.get(ITEM)!.status === 'done' && !h.tracked(alpha))
      assert.equal(headingOn(alpha), `<html><body><h1>New heading alpha</h1></body></html>`)

      // beta was neither polled for work, tracked, nor given an agent turn; the runner is still up.
      assert.equal(h.runError, null, 'run() did not exit')
      assert.equal(h.tracked(beta), undefined)
      assert.equal(beta.world.items.get(ITEM)!.comments.length, 0)
      assert.equal(beta.fake.calls.length, betaCallsBefore, 'beta was not polled and got no tool calls while signed out')
      assert.equal(h.orchestrator.status().filter((r) => r.origin === beta.fake.origin).length, 0)

      // Restore beta: its pending request is picked up and walked through release.
      beta.fake.failRefresh = false
      await walkToReview(h, [beta])
      beta.world.approve(ITEM)
      await h.waitFor('beta released', () => beta.items.get(ITEM)!.status === 'done' && !h.tracked(beta))
      assert.equal(headingOn(beta), `<html><body><h1>New heading beta</h1></body></html>`)
      assert.equal(h.runError, null, 'run() is still up')
      assert.deepEqual(h.slots.inUse(), [])
      assert.deepEqual(h.failures(), [])
    })
  })

  it('applies the repo settings: cost limit stops the agent; uncommitted edits are ignored; a committed change applies to the next request', { skip: needWt }, async () => {
    await withMulti({ sites: [{ name: 'alpha', fake: 0, yml: 'costLimitUsd: 0.04\n' }], costUsd: 0.05 }, async (h) => {
      const [alpha] = h.sites as [SiteRef]
      h.add(alpha)
      await h.waitFor('triage', () => h.tracked(alpha)?.phase === 'discussion')
      assert.equal(h.tracked(alpha)!.settings?.costLimitUsd, 0.04, 'the committed limit was applied')
      assert.ok(h.tracked(alpha)!.costUsd >= 0.05)

      // An UNCOMMITTED edit in the checkout raising the limit is ignored.
      writeFileSync(join(alpha.repo, '.nooted', 'runner.yml'), `url: ${alpha.fake.origin}\nproject: ${PROJECT}\ncostLimitUsd: 5\n`)
      alpha.world.setStatus(ITEM, 'in_progress')
      await h.waitFor('needs attention', () => h.tracked(alpha)?.phase === 'needs_attention')
      assert.equal(h.tracked(alpha)!.settings?.costLimitUsd, 0.04)
      assert.match(alpha.world.items.get(ITEM)!.comments.at(-1)!.body, /reaches the limit of \$0\.04/)
      assert.equal(h.turns().filter((t) => t.phase === 'implementing').length, 0, 'no implementing turn ran')

      // Revert the working tree, then MERGE a raised limit on the remote (what a reviewed change does).
      git(alpha.repo, 'checkout', '--', '.nooted/runner.yml')
      const pusher = join(h.root, 'pusher')
      execFileSync('git', ['clone', '-q', alpha.remote, pusher], { stdio: 'ignore' })
      writeFileSync(join(pusher, '.nooted', 'runner.yml'), `url: ${alpha.fake.origin}\nproject: ${PROJECT}\ncostLimitUsd: 5\n`)
      git(pusher, 'commit', '-qam', 'raise the cost limit')
      git(pusher, 'push', '-q', 'origin', 'main')
      // The runner never moves the checkout's main on its own; the person who merged updates it.
      git(alpha.repo, 'pull', '-q', '--ff-only', 'origin', 'main')

      // A new request picks the merged settings up; the stopped one resumes with them on a comment.
      h.add(alpha, 'req00002')
      // (the repo is fetched when the worktree is prepared and the settings are re-read before the first turn)
      await h.waitFor('second request triaged', () => h.tracked(alpha, 'req00002')?.phase === 'discussion')
      assert.equal(h.tracked(alpha, 'req00002')!.settings?.costLimitUsd, 5, 'the merged change applies to the next request')
      alpha.world.humanComment(ITEM, 'please continue')
      await h.waitFor('resumed and implemented', () => h.tracked(alpha)?.phase === 'review')
      assert.equal(h.tracked(alpha)!.settings?.costLimitUsd, 5)
      assert.deepEqual(h.failures(), [])
    })
  })

  it('honours `remote` from the committed settings and the ceiling `maxCostLimitUsd`', { skip: needWt }, async () => {
    await withMulti({ sites: [{ name: 'alpha', fake: 0, remoteName: 'upstream', yml: 'costLimitUsd: 100\n' }], maxCostLimitUsd: 0.04 }, async (h) => {
      const [alpha] = h.sites as [SiteRef]
      const before = h.remoteMain(alpha)
      h.add(alpha)
      await h.waitFor('triage', () => h.tracked(alpha)?.phase === 'discussion')
      assert.equal(h.tracked(alpha)!.settings?.remote, 'upstream')
      assert.equal(h.tracked(alpha)!.settings?.costLimitUsd, 0.04, 'clamped to the global ceiling')
      // Raise the ceiling-bound test: go makes the implementing turn refuse (cost 0.05 >= 0.04).
      alpha.world.setStatus(ITEM, 'in_progress')
      await h.waitFor('needs attention', () => h.tracked(alpha)?.phase === 'needs_attention')
      assert.equal(h.remoteMain(alpha), before)
    })
  })

  it('walks a request on a repo with remote: upstream through release', { skip: needWt }, async () => {
    await withMulti({ sites: [{ name: 'alpha', fake: 0, remoteName: 'upstream' }] }, async (h) => {
      const [alpha] = h.sites as [SiteRef]
      const before = h.remoteMain(alpha)
      await walkToReview(h, [alpha])
      alpha.world.approve(ITEM)
      await h.waitFor('released', () => alpha.items.get(ITEM)!.status === 'done' && !h.tracked(alpha))
      assert.notEqual(h.remoteMain(alpha), before, 'the push went to the configured remote')
      assert.equal(headingOn(alpha), `<html><body><h1>New heading alpha</h1></body></html>`)
    })
  })

  it('legacy config (url + projects[]), legacy auth.json and a version 1 state file migrate and run a request end to end', { skip: needWt }, async () => {
    await withMulti({ sites: [{ name: 'alpha', fake: 0, noYml: true }], legacy: true }, async (h) => {
      const [alpha] = h.sites as [SiteRef]
      // auth.json moved to the per-origin file; the v1 state was stamped with the origin and backed up.
      assert.equal(existsSync(h.legacyAuthFile), false)
      assert.ok(existsSync(authFileFor(h.authDir, alpha.fake.origin)))
      assert.ok(h.legacy.authLog.some((l) => l.includes('Moved the existing sign-in')))
      assert.ok(existsSync(h.legacy.v1Backup))
      assert.deepEqual(h.migratedKeys, [requestKey(alpha.fake.origin, 'old0001')])
      assert.equal(JSON.parse(readFileSync(join(h.root, 'state', 'state.json'), 'utf8')).version, 2)

      const before = h.remoteMain(alpha)
      await walkToReview(h, [alpha])
      alpha.world.approve(ITEM)
      await h.waitFor('released', () => alpha.items.get(ITEM)!.status === 'done' && !h.tracked(alpha))
      assert.notEqual(h.remoteMain(alpha), before)
      assert.equal(headingOn(alpha), `<html><body><h1>New heading alpha</h1></body></html>`)
      assert.ok(Object.keys(h.state.state.projects).includes(projectKey(alpha.fake.origin, PROJECT)))
    })
  })

  // Runs everywhere (no `wt`): git worktrees stand in; covers the isolation and untrusted-skip rules up to review.
  it('without wt: two origins reuse one item id without crossing; an untrusted repo is skipped; dismissal tears both down', async () => {
    await withMulti({ sites: [{ name: 'alpha', fake: 0 }, { name: 'beta', fake: 1 }, { name: 'gamma', fake: 2 }], trusted: [0, 1], wtShim: true }, async (h) => {
      const [alpha, beta, gamma] = h.sites as [SiteRef, SiteRef, SiteRef]
      h.add(gamma)
      await walkToReview(h, [alpha, beta])
      assert.notEqual(h.tracked(alpha)!.sessionId, h.tracked(beta)!.sessionId)
      assert.ok(h.skipLog.some((l) => l.includes(gamma.repo) && l.includes('not in `origins`')))
      assert.equal(gamma.fake.calls.length, 0)
      const wt = [h.tracked(alpha)!.worktreePath!, h.tracked(beta)!.worktreePath!]
      const pids = [h.tracked(alpha)!, h.tracked(beta)!].map((t) => h.tunnelPid(h.port + t.slot!)!)
      alpha.world.setStatus(ITEM, 'dismissed')
      await h.waitFor('alpha torn down', () => !h.tracked(alpha))
      assert.ok(h.tracked(beta), 'beta is unaffected by alpha being dismissed')
      assert.equal(existsSync(wt[0]!), false)
      assert.equal(existsSync(wt[1]!), true)
      beta.world.setStatus(ITEM, 'dismissed')
      await h.waitFor('beta torn down', () => !h.tracked(beta))
      for (const pid of pids) await until('tunnel process gone', () => !alive(pid))
      assert.deepEqual(h.slots.inUse(), [])
      assert.deepEqual(h.failures(), [])
    })
  })

  it('without wt: an origin needing login is skipped while the other works, and resumes after login; run() stays up', async () => {
    await withMulti({ sites: [{ name: 'alpha', fake: 0 }, { name: 'beta', fake: 1 }], wtShim: true }, async (h) => {
      const [alpha, beta] = h.sites as [SiteRef, SiteRef]
      beta.fake.failRefresh = true
      beta.fake.revokeAccessTokens()
      h.startRun()
      h.add(beta)
      await walkToReview(h, [alpha])
      assert.equal(h.runError, null)
      assert.equal(h.tracked(beta), undefined)
      assert.equal(beta.world.items.get(ITEM)!.comments.length, 0)
      beta.fake.failRefresh = false
      await walkToReview(h, [beta])
      assert.equal(h.runError, null)
    })
  })
})

describe('preview domain', () => {
  it('serves two previews at once through one tunnel, and drops one without disturbing the other', async () => {
    await withMulti({ sites: [{ name: 'shop', fake: 0 }, { name: 'blog', fake: 1 }], previewDomain: 'example.com', wtShim: needWt !== false }, async (h) => {
      const [shop, blog] = h.sites as [SiteRef, SiteRef]
      const items = [h.add(shop), h.add(blog, 'req00002')]
      await h.waitFor('both triaged', () => h.agentComments(shop).length > 0 && h.agentComments(blog, 'req00002').length > 0)
      shop.world.setStatus(items[0]!.id, 'in_progress')
      blog.world.setStatus(items[1]!.id, 'in_progress')
      await h.waitFor('both in review', () => h.tracked(shop)?.phase === 'review' && h.tracked(blog, 'req00002')?.phase === 'review')
      const a = h.tracked(shop)!
      const b = h.tracked(blog, 'req00002')!
      assert.notEqual(a.previewUrl, b.previewUrl)
      for (const [r, site] of [[a, shop], [b, blog]] as const) {
        assert.match(r.previewUrl!, /^https:\/\/nooted-[a-z2-7]{26}\.example\.com$/)
        assert.equal(r.previewUrl, `https://${r.previewHost}`)
        const page = await h.visit(r.previewUrl!)
        assert.equal(page.status, 200)
        assert.match(page.body, new RegExp(`New heading ${site.name}`))
        assert.equal(page.previewHost, r.previewHost, 'the dev server was started with its own host name')
      }
      assert.equal(h.sharedTunnelPids().length, 1)
      shop.world.setStatus(ITEM, 'dismissed')
      await h.waitFor('the first torn down', () => h.tracked(shop) === undefined)
      assert.equal((await h.visit(a.previewUrl!)).status, 404)
      assert.equal((await h.visit(b.previewUrl!)).status, 200)
      assert.equal(h.sharedTunnelPids().length, 1)
      assert.deepEqual(h.failures(), [])
    })
  })
})
