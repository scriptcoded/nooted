import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { NeedsLoginError, authFileFor } from './auth.ts'
import { NoUsableOriginError } from './orchestrator.ts'
import { originSlug } from './origin.ts'
import { compactEcho, main, preflight, REQUIRED_BINARIES, type CliDeps, type CliProject } from './cli.ts'
import { defaultPaths, loadConfig } from './config.ts'
import { createRuntime } from './runtime.ts'
import { createStateStore, requestKey, type TrackedRequest } from './state.ts'

const ORIGIN = 'https://nooted.test'

function setup(extraConfig: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cli-'))
  const repo = join(dir, 'repo')
  mkdirSync(join(repo, '.git'), { recursive: true })
  const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'cfg'), XDG_STATE_HOME: join(dir, 'state') }
  const configFile = join(dir, 'config.json')
  writeFileSync(configFile, JSON.stringify({ url: 'https://nooted.test', projects: [{ id: 'p1', name: 'Shop', repo }], ...extraConfig }))
  return { dir, repo, env, configFile }
}

type Fakes = { logins: Array<{ url: string; authFile: string }>; out: string; err: string; calls: string[]; fire(): void; deps: CliDeps }

function fakes(env: NodeJS.ProcessEnv, run: (signal: AbortSignal, calls: string[]) => Promise<void> = async () => {}): Fakes {
  const f = { logins: [] as Array<{ url: string; authFile: string }>, out: '', err: '', calls: [] as string[], handler: (() => {}) as () => void } as Fakes & { handler: () => void }
  f.deps = {
    stdout: (t) => void (f.out += t),
    stderr: (t) => void (f.err += t),
    env,
    hasBinary: () => true,
    createRuntime: async () => ({
      orchestrator: {
        run: (signal: AbortSignal) => run(signal, f.calls),
        shutdown: async () => void f.calls.push('shutdown'),
        idle: async () => void f.calls.push('idle'),
      } as never,
      abortAgents: () => void f.calls.push('abortAgents'),
      close: async () => void f.calls.push('close'),
    }),
    login: async (o) => void (f.calls.push('login'), f.logins.push({ url: o.url, authFile: o.authFile })),
    runInit: async () => 0,
    listProjects: async () => [{ origin: ORIGIN, projectId: 'p1', name: 'Shop', repo: '/repo' }],
    onSignal(h) {
      f.handler = h
      return () => void f.calls.push('offSignal')
    },
  }
  f.fire = () => f.handler()
  return f
}

const request = (over: Partial<TrackedRequest>): TrackedRequest => ({
  origin: ORIGIN,
  itemId: 'i1',
  projectId: 'p1',
  phase: 'review',
  branch: 'nooted/i1',
  worktreePath: null,
  sessionId: 's',
  slot: null,
  previewUrl: null,
  reviewedSha: null,
  handledCommentAt: 0,
  costUsd: 0,
  lastError: null,
  attentionReason: null,
  createdAt: 1,
  updatedAt: 1,
  ...over,
})

describe('cli arguments', () => {
  it('exits 2 for unknown commands, unknown options and no command; 0 for --help', async () => {
    const f = fakes({})
    assert.equal(await main(['frobnicate'], f.deps), 2)
    assert.match(f.err, /Unknown command: frobnicate/)
    assert.equal(await main(['run', '--bogus'], f.deps), 2)
    assert.equal(await main([], f.deps), 2)
    assert.equal(await main(['run', '--config'], f.deps), 2)
    assert.equal(await main(['adopt'], f.deps), 2)
    const h = fakes({})
    assert.equal(await main(['--help'], h.deps), 0)
    assert.match(h.out, /Usage: nooted-runner/)
  })

  it('ignores a literal leading `--` (pnpm passes it through to the script)', async () => {
    const f = fakes({})
    assert.equal(await main(['--', '--help'], f.deps), 0)
    assert.match(f.out, /Usage: nooted-runner/)
    assert.equal(await main(['--', 'frobnicate'], f.deps), 2)
    assert.match(f.err, /Unknown command: frobnicate/)
  })

  it('exits 1 for an unreadable config', async () => {
    const f = fakes({})
    assert.equal(await main(['run', '--config', '/nonexistent/config.json'], f.deps), 1)
    assert.match(f.err, /Config file not found/)
  })
})

describe('preflight', () => {
  it('names each missing binary with an install hint', () => {
    const lines = preflight((n) => n === 'git')
    assert.equal(lines.length, REQUIRED_BINARIES.length - 1)
    assert.ok(lines.some((l) => /`claude`.*install/i.test(l)))
    assert.ok(lines.some((l) => /`wt`/.test(l)))
    assert.ok(lines.some((l) => /`cloudflared`/.test(l)))
    assert.deepEqual(preflight(() => true), [])
  })

  it('run refuses to start and does not build the runtime', async () => {
    const s = setup()
    const f = fakes(s.env)
    f.deps.hasBinary = (n) => n !== 'wt'
    assert.equal(await main(['run', '--config', s.configFile], f.deps), 1)
    assert.match(f.err, /Missing required program `wt`/)
    assert.deepEqual(f.calls, [])
  })
})

describe('status', () => {
  it('prints a table from a seeded state file without any runtime', async () => {
    const s = setup()
    const store = createStateStore(join(defaultPaths(s.env).stateDir, 'state.json'))
    store.load()
    store.put(request({ itemId: 'item-a', previewUrl: 'https://x.trycloudflare.com' }))
    store.put(request({ itemId: 'item-b', phase: 'needs_attention', branch: null, attentionReason: 'The install step failed' }))
    store.save()
    const f = fakes(s.env)
    assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
    const lines = f.out.trimEnd().split('\n')
    assert.match(lines[0]!, /ITEM\s+ORIGIN\s+PROJECT\s+PHASE\s+BRANCH\s+PREVIEW\s+NOTE/)
    assert.match(lines.find((l) => l.startsWith('item-a'))!, /https:\/\/nooted\.test\s+Shop\s+review\s+nooted\/i1\s+https:\/\/x\.trycloudflare\.com\s+-/)
    assert.match(lines.find((l) => l.startsWith('item-b'))!, /needs_attention\s+-\s+-\s+The install step failed/)
    assert.equal(lines.at(-1), 'origins: https://nooted.test not signed in')
    assert.deepEqual(f.calls, [])
  })

  it('lists requests of two origins (same item id) with their origins and whether each is signed in', async () => {
    const s = setup()
    const store = createStateStore(join(defaultPaths(s.env).stateDir, 'state.json'))
    store.load()
    store.put(request({ itemId: 'same' }))
    store.put(request({ itemId: 'same', origin: 'https://two.test' }))
    store.save()
    // A token file exists for the second origin only.
    const file = authFileFor(defaultPaths(s.env).authDir, 'https://two.test')
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, '{}')
    const f = fakes(s.env)
    assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
    const lines = f.out.trimEnd().split('\n')
    assert.equal(lines.filter((l) => l.startsWith('same')).length, 2)
    assert.ok(lines.some((l) => /^same\s+https:\/\/two\.test\s/.test(l)))
    assert.equal(lines.at(-1), 'origins: https://nooted.test not signed in; https://two.test signed in')
  })

  describe('origin sign-in lines', () => {
    const seed = (s: ReturnType<typeof setup>, since: number, tokenMtimeMs: number | null, detail?: string) => {
      const store = createStateStore(join(defaultPaths(s.env).stateDir, 'state.json'))
      store.load()
      store.put(request({ itemId: 'a' }))
      store.setOriginSignIn(ORIGIN, { needsLogin: true, ...(detail ? { detail } : {}), since })
      store.save()
      if (tokenMtimeMs !== null) {
        const file = authFileFor(defaultPaths(s.env).authDir, ORIGIN)
        mkdirSync(join(file, '..'), { recursive: true })
        writeFileSync(file, '{}')
        utimesSync(file, tokenMtimeMs / 1000, tokenMtimeMs / 1000)
      }
      const f = fakes(s.env)
      return f
    }
    const last = (out: string) => out.trimEnd().split('\n').at(-1)

    it('says signed in when a token file exists and nothing is recorded', async () => {
      const s = setup()
      const f = seed(s, 0, 5000)
      const store = createStateStore(join(defaultPaths(s.env).stateDir, 'state.json'))
      store.load()
      store.setOriginSignIn(ORIGIN, null)
      store.save()
      assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
      assert.equal(last(f.out), `origins: ${ORIGIN} signed in`)
    })

    it('says not signed in without a token file', async () => {
      const s = setup()
      const f = seed(s, 5000, null)
      assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
      assert.equal(last(f.out), `origins: ${ORIGIN} not signed in`)
    })

    it('says to run login when the runner recorded needs-login after the token file was written', async () => {
      const s = setup()
      const f = seed(s, 9000, 5000, 'token expired')
      assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
      assert.equal(last(f.out), `origins: ${ORIGIN} needs login (token expired) — run: nooted-runner login ${ORIGIN}`)
    })

    it('omits the detail when there is none', async () => {
      const s = setup()
      const f = seed(s, 9000, 5000)
      assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
      assert.equal(last(f.out), `origins: ${ORIGIN} needs login — run: nooted-runner login ${ORIGIN}`)
    })

    it('ignores a recorded needs-login that is older than the token file (a later login happened)', async () => {
      const s = setup()
      const f = seed(s, 5000, 9000, 'token expired')
      assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
      assert.equal(last(f.out), `origins: ${ORIGIN} signed in`)
    })
  })

  it('migrates a version 1 state file with the old config url and keeps a backup', async () => {
    const s = setup()
    const file = join(defaultPaths(s.env).stateDir, 'state.json')
    const { origin: _o, ...v1req } = request({ itemId: 'old-1' })
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, JSON.stringify({ version: 1, projects: {}, requests: { 'old-1': v1req } }))
    const f = fakes(s.env)
    assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
    assert.match(f.out, /old-1\s+https:\/\/nooted\.test/)
    assert.ok(existsSync(`${file}.v1.bak`))
  })

  it('says so when nothing is tracked', async () => {
    const s = setup()
    const f = fakes(s.env)
    assert.equal(await main(['status', '--config', s.configFile], f.deps), 0)
    assert.match(f.out, /No tracked requests/)
  })
})

describe('adopt', () => {
  it('queues an adoption file for the running runner', async () => {
    const s = setup()
    const f = fakes(s.env)
    assert.equal(await main(['adopt', 'item-9', '--config', s.configFile], f.deps), 0)
    const file = join(defaultPaths(s.env).stateDir, 'adopt', `${originSlug(ORIGIN)}-item-9.json`)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { itemId: 'item-9', projectId: 'p1', origin: ORIGIN })
  })

  it('says it is already tracked when the item is tracked on that origin', async () => {
    const s = setup()
    const store = createStateStore(join(defaultPaths(s.env).stateDir, 'state.json'))
    store.load()
    store.put(request({ itemId: 'item-9' }))
    store.save()
    const f = fakes(s.env)
    assert.equal(await main(['adopt', 'item-9', '--config', s.configFile], f.deps), 0)
    assert.match(f.out, /already tracked/)
    assert.ok(store.get(requestKey(ORIGIN, 'item-9')))
  })

  it('needs --project when several projects are configured, and rejects an unknown one', async () => {
    const s = setup()
    const f = fakes(s.env)
    const two: CliProject[] = [
      { origin: ORIGIN, projectId: 'p1', repo: s.repo },
      { origin: 'https://two.test', projectId: 'p2', name: 'Blog', repo: s.repo },
    ]
    f.deps.listProjects = async () => two
    assert.equal(await main(['adopt', 'x', '--config', s.configFile], f.deps), 2)
    assert.equal(await main(['adopt', 'x', '--project', 'nope', '--config', s.configFile], f.deps), 1)
    assert.equal(existsSync(join(defaultPaths(s.env).stateDir, 'adopt')), false)
    // by id or by name; the origin comes from the resolved project
    assert.equal(await main(['adopt', 'x', '--project', 'Blog', '--config', s.configFile], f.deps), 0)
    const file = join(defaultPaths(s.env).stateDir, 'adopt', `${originSlug('https://two.test')}-x.json`)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { itemId: 'x', projectId: 'p2', origin: 'https://two.test' })
  })

  it('refuses a project id that exists on several origins', async () => {
    const s = setup()
    const f = fakes(s.env)
    f.deps.listProjects = async () => [
      { origin: ORIGIN, projectId: 'p1', repo: s.repo },
      { origin: 'https://two.test', projectId: 'p1', repo: s.repo },
    ]
    assert.equal(await main(['adopt', 'x', '--project', 'p1', '--config', s.configFile], f.deps), 1)
    assert.match(f.err, /several origins/)
  })
})

describe('--origin', () => {
  const TWO = 'https://two.test'
  const dup = (repo: string): CliProject[] => [
    { origin: ORIGIN, projectId: 'p1', repo },
    { origin: TWO, projectId: 'p1', repo },
  ]

  it('adopt: ambiguous without --origin says to pass it; with --origin resolves', async () => {
    const s = setup({ origins: [TWO] })
    const f = fakes(s.env)
    f.deps.listProjects = async () => dup(s.repo)
    assert.equal(await main(['adopt', 'x', '--project', 'p1', '--config', s.configFile], f.deps), 1)
    assert.match(f.err, /Project p1 exists on several origins \(https:\/\/nooted\.test, https:\/\/two\.test\); pass --origin <url>\./)
    assert.equal(await main(['adopt', 'x', '--project', 'p1', '--origin', `${TWO}/`, '--config', s.configFile], f.deps), 0)
    const file = join(defaultPaths(s.env).stateDir, 'adopt', `${originSlug(TWO)}-x.json`)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { itemId: 'x', projectId: 'p1', origin: TWO })
  })

  it('adopt: an untrusted or invalid --origin is a usage error', async () => {
    const s = setup()
    const f = fakes(s.env)
    f.deps.listProjects = async () => dup(s.repo)
    assert.equal(await main(['adopt', 'x', '--project', 'p1', '--origin', 'https://evil.test', '--config', s.configFile], f.deps), 2)
    assert.match(f.err, /not a trusted origin/)
    assert.equal(await main(['adopt', 'x', '--project', 'p1', '--origin', 'nonsense', '--config', s.configFile], f.deps), 2)
    assert.equal(existsSync(join(defaultPaths(s.env).stateDir, 'adopt')), false)
  })

  it('init: ambiguous without --origin; with --origin the project gets that origin; untrusted is exit 2', async () => {
    const s = setup({ origins: [TWO] })
    const f = fakes(s.env)
    f.deps.listProjects = async () => dup(s.repo)
    const projects: Array<{ origin?: string }> = []
    f.deps.runInit = async (_d, p) => (projects.push(p), 0)
    assert.equal(await main(['init', 'p1', '--config', s.configFile], f.deps), 1)
    assert.match(f.err, /exists on several origins .*pass --origin <url>\./)
    assert.equal(projects.length, 0)
    assert.equal(await main(['init', 'p1', '--origin', TWO, '--config', s.configFile], f.deps), 0)
    assert.equal(projects[0]?.origin, TWO)
    assert.equal(await main(['init', 'p1', '--origin', 'https://evil.test', '--config', s.configFile], f.deps), 2)
  })
})

describe('run', () => {
  it('on SIGTERM aborts the loop, starts shutdown, kills agent turns, then closes, and exits 0', async () => {
    const s = setup()
    let sawAbort = false
    const f = fakes(s.env, (signal, calls) => {
      calls.push('run')
      return new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => {
          sawAbort = true
          resolve()
        }),
      )
    })
    const done = main(['run', '--dry-run', '--config', s.configFile], f.deps)
    for (let i = 0; i < 100 && !f.calls.includes('run'); i++) await new Promise((r) => setTimeout(r, 10))
    f.fire()
    f.fire() // a second signal is harmless
    assert.equal(await done, 0)
    assert.ok(sawAbort)
    assert.deepEqual(f.calls, ['run', 'offSignal', 'shutdown', 'abortAgents', 'idle', 'close'])
  })

  it('prints a banner and echoes runner events compactly to stdout', async () => {
    const s = setup({ pollIntervalMs: 7000 })
    const f = fakes(s.env)
    f.deps.listProjects = async () => [
      { origin: ORIGIN, projectId: 'p1', repo: '/a' },
      { origin: ORIGIN, projectId: 'p2', repo: '/b' },
      { origin: 'https://two.test', projectId: 'p3', repo: '/c' },
    ]
    let echo: ((line: string) => void) | undefined
    f.deps.createRuntime = async (_c, o) => {
      echo = o.echo
      return {
        orchestrator: {
          run: async () => {
            echo!('2026-11-30T12:34:56.000Z INFO i1: review -> implementing\n')
            echo!('2026-11-30T12:34:57.000Z WARN i1 needs attention: A required service check failed.\n\nRequired service check "db" failed (exit 1): pg_isready\n')
          },
          shutdown: async () => {},
          idle: async () => {},
        } as never,
        abortAgents: () => {},
        close: async () => {},
      }
    }
    assert.equal(await main(['run', '--config', s.configFile], f.deps), 0)
    assert.match(f.out, /^nooted-runner started: 3 projects on 2 origins, polling every 7s\.\n/)
    assert.match(f.out, /Logs: .*\n/)
    assert.match(f.out, /Ctrl-C to stop\./)
    assert.match(f.out, /^\d\d:\d\d:\d\d i1: review -> implementing$/m)
    assert.match(f.out, /^\d\d:\d\d:\d\d WARN i1 needs attention: A required service check failed\.$/m)
    assert.match(f.out, /^ {9}Required service check "db" failed \(exit 1\): pg_isready$/m)
    assert.doesNotMatch(f.out, /2026-11-30T/)
  })

  it('compactEcho passes unparseable lines through', () => {
    assert.equal(compactEcho('plain'), 'plain\n')
  })

  it('explains that no origin is usable when the runner gives up, and exits 1', async () => {
    const s = setup()
    const f = fakes(s.env, async () => {
      throw new NoUsableOriginError([ORIGIN])
    })
    assert.equal(await main(['run', '--config', s.configFile], f.deps), 1)
    assert.match(f.err, /No usable Nooted origin.*nooted-runner login https:\/\/nooted\.test/)
    assert.ok(f.calls.includes('shutdown') && f.calls.includes('close'))
  })

  it('tells the person to log in on NeedsLoginError and exits 1, still shutting down', async () => {
    const s = setup()
    const f = fakes(s.env, async () => {
      throw new NeedsLoginError()
    })
    assert.equal(await main(['run', '--config', s.configFile], f.deps), 1)
    assert.match(f.err, /Run `nooted-runner login`/)
    assert.ok(f.calls.includes('shutdown') && f.calls.includes('close'))
  })
})

describe('login', () => {
  it('calls login with the only trusted origin and reports success', async () => {
    const s = setup()
    const f = fakes(s.env)
    assert.equal(await main(['login', '--config', s.configFile], f.deps), 0)
    assert.deepEqual(f.calls, ['login'])
    assert.equal(f.logins[0]!.url, 'https://nooted.test')
    assert.equal(f.logins[0]!.authFile, authFileFor(defaultPaths(s.env).authDir, 'https://nooted.test'))
    assert.match(f.out, /Signed in/)
  })

  it('warns when the origin given is not in origins, still exit 0', async () => {
    const s = setup()
    const f = fakes(s.env)
    assert.equal(await main(['login', 'https://other.test/x', '--config', s.configFile], f.deps), 0)
    assert.equal(f.logins[0]!.url, 'https://other.test')
    assert.match(f.out, /Signed in, but https:\/\/other\.test is not listed in `origins` in the runner config, so no project will use it until you add it\./)
  })

  it('with several trusted origins and no argument exits 2 and lists them', async () => {
    const s = setup({ origins: ['https://two.test'] })
    const f = fakes(s.env)
    assert.equal(await main(['login', '--config', s.configFile], f.deps), 2)
    assert.match(f.err, /https:\/\/nooted\.test/)
    assert.match(f.err, /https:\/\/two\.test/)
    assert.deepEqual(f.calls, [])
  })

  it('resolves a project id or name to its origin through the resolved projects (default)', async () => {
    const s = setup({ origins: ['https://two.test'] })
    const f = fakes(s.env)
    f.deps.listProjects = async () => [
      { origin: ORIGIN, projectId: 'p1', name: 'Shop', repo: s.repo },
      { origin: 'https://two.test', projectId: 'repo-local', repo: s.repo },
    ]
    assert.equal(await main(['login', 'repo-local', '--config', s.configFile], f.deps), 0)
    assert.equal(f.logins[0]!.url, 'https://two.test')
    assert.equal(await main(['login', 'Shop', '--config', s.configFile], f.deps), 0)
    assert.equal(f.logins[1]!.url, ORIGIN)
    assert.equal(await main(['login', 'Nope', '--config', s.configFile], f.deps), 1)
  })

  it('resolves a project name to its origin via originForProject', async () => {
    const s = setup({ origins: ['https://two.test'] })
    const f = fakes(s.env)
    f.deps.originForProject = (_c, key) => (key === 'Shop' ? 'https://two.test' : undefined)
    assert.equal(await main(['login', 'Shop', '--config', s.configFile], f.deps), 0)
    assert.equal(f.logins[0]!.url, 'https://two.test')
    assert.equal(await main(['login', 'Nope', '--config', s.configFile], f.deps), 1)
  })
})

describe('doctor', () => {
  type Answer = { status: number; headers?: Record<string, string>; body?: string } | 'down'
  function seed(requests: Partial<TrackedRequest>[]) {
    const s = setup()
    const store = createStateStore(join(defaultPaths(s.env).stateDir, 'state.json'))
    store.load()
    for (const r of requests) store.put(request(r))
    store.save()
    return s
  }
  function doctorDeps(answers: Record<string, Answer>, opts: { running?: boolean | null; exists?: boolean; tail?: string[] | null } = {}) {
    const probed: string[] = []
    return {
      probed,
      doctor: {
        fetch: (async (url: string) => {
          probed.push(url)
          const a = answers[url] ?? 'down'
          if (a === 'down') throw new Error('connect ECONNREFUSED 127.0.0.1')
          return new Response(a.body ?? 'x', { status: a.status, headers: a.headers ?? {} })
        }) as unknown as typeof fetch,
        runnerProcess: () => (opts.running === null ? null : { running: opts.running !== false, ...(opts.running !== false ? { pid: 4242 } : {}) }),
        exists: () => opts.exists !== false,
        tail: () => (opts.tail === undefined ? ['line a', 'line b'] : opts.tail),
      },
    }
  }
  const PREVIEW = 'https://x.trycloudflare.com'
  const live = { itemId: 'abc12345', phase: 'review' as const, slot: 3, worktreePath: '/wt/abc', previewUrl: PREVIEW }
  const run = async (s: ReturnType<typeof setup>, d: ReturnType<typeof doctorDeps>, ...args: string[]) => {
    const f = fakes(s.env)
    f.deps.doctor = d.doctor
    const code = await main(['doctor', ...args, '--config', s.configFile], f.deps)
    return { code, out: f.out, err: f.err }
  }

  it('prints PASS for everything and exits 0 when all is fine', async () => {
    const s = seed([live])
    const d = doctorDeps({ 'http://127.0.0.1:4903/': { status: 200 }, [PREVIEW]: { status: 200 } })
    const r = await run(s, d)
    assert.equal(r.code, 0)
    const lines = r.out.trimEnd().split('\n')
    assert.equal(lines[0], 'Request abc12345 (https://nooted.test, project p1, phase review)')
    assert.equal(lines[1], 'PASS  runner process: a `nooted-runner run` process is running (pid 4242)')
    assert.equal(lines[2], 'PASS  worktree: /wt/abc')
    assert.equal(lines[3], 'PASS  dev server: http://127.0.0.1:4903/ answered HTTP 200')
    assert.equal(lines[4], `PASS  preview URL: ${PREVIEW} answered HTTP 200`)
    assert.equal(lines[5], 'Logs:')
    const slug = originSlug(ORIGIN)
    for (const n of ['runner.log', 'agent.log', 'preview.log', 'tunnel.log']) assert.ok(lines.some((l) => l.trim().startsWith(n) && l.includes(n)))
    assert.ok(lines.some((l) => l.includes(`${slug}/abc12345/tunnel.log`)))
    assert.doesNotMatch(r.out, /FAIL/)
  })

  it('dev server down: FAIL with the preview.log tail and path, exit 1', async () => {
    const s = seed([live])
    const r = await run(s, doctorDeps({ [PREVIEW]: { status: 200 } }))
    assert.equal(r.code, 1)
    assert.match(r.out, /^FAIL  dev server: http:\/\/127\.0\.0\.1:4903\/ did not answer \(connect ECONNREFUSED/m)
    assert.match(r.out, /The dev server is the problem/)
    assert.match(r.out, /Last lines of preview\.log \(.*preview\.log\):\n {2}line a\n {2}line b/)
  })

  it('tunnel not connected (530 and 1033): FAIL naming the tunnel, with the tunnel.log tail', async () => {
    for (const a of [{ status: 530 }, { status: 404, body: 'error code: 1033' }] as Answer[]) {
      const s = seed([live])
      const r = await run(s, doctorDeps({ 'http://127.0.0.1:4903/': { status: 200 }, [PREVIEW]: a }))
      assert.equal(r.code, 1)
      assert.match(r.out, /^FAIL  preview URL: .*the tunnel is up but not connected yet/m)
      assert.match(r.out, /the tunnel is the problem/)
      assert.match(r.out, /Last lines of tunnel\.log/)
      assert.match(r.out, /^PASS  dev server/m)
    }
  })

  it('tunnel not reachable at all', async () => {
    const s = seed([live])
    const r = await run(s, doctorDeps({ 'http://127.0.0.1:4903/': { status: 200 } }))
    assert.match(r.out, /^FAIL  preview URL: .*the tunnel is not reachable \(connect ECONNREFUSED/m)
    assert.equal(r.code, 1)
  })

  it('FAILs a missing worktree and a stopped runner; SKIPs what is not applicable', async () => {
    const s = seed([live])
    const r = await run(s, doctorDeps({ 'http://127.0.0.1:4903/': { status: 200 }, [PREVIEW]: { status: 200 } }, { running: false, exists: false }))
    assert.match(r.out, /^FAIL  runner process: no `nooted-runner run` process found/m)
    assert.match(r.out, /^FAIL  worktree: \/wt\/abc does not exist/m)
    assert.equal(r.code, 1)

    const s2 = seed([{ itemId: 'q1', phase: 'discussion', slot: null, worktreePath: null, previewUrl: null }])
    const r2 = await run(s2, doctorDeps({}, { running: null }))
    assert.equal(r2.code, 0)
    assert.match(r2.out, /^SKIP  runner process: cannot look for processes/m)
    assert.match(r2.out, /^SKIP  dev server: no preview slot is assigned/m)
    assert.match(r2.out, /^SKIP  preview URL: not set/m)
  })

  it('a review without a preview URL fails', async () => {
    const s = seed([{ ...live, previewUrl: null }])
    const r = await run(s, doctorDeps({ 'http://127.0.0.1:4903/': { status: 200 } }))
    assert.match(r.out, /^FAIL  preview URL: not set yet; the runner publishes it as soon as the tunnel prints its address/m)
  })

  it('uses portBase from the config', async () => {
    const s = setup({ portBase: 5000 })
    const store = createStateStore(join(defaultPaths(s.env).stateDir, 'state.json'))
    store.load()
    store.put(request({ ...live }))
    store.save()
    const d = doctorDeps({ 'http://127.0.0.1:5003/': { status: 200 }, [PREVIEW]: { status: 200 } })
    assert.equal((await run(s, d)).code, 0)
  })

  it('picks the only request, accepts a unique prefix, and rejects unknown or ambiguous ids with exit 2', async () => {
    const s = seed([live, { ...live, itemId: 'abc99999' }, { ...live, itemId: 'zzz00001' }])
    const d = doctorDeps({})
    const none = await run(s, d)
    assert.equal(none.code, 2)
    assert.match(none.err, /Several requests are tracked; say which:\n {2}nooted-runner doctor abc12345/)
    assert.equal((await run(s, d, 'nope')).code, 2)
    const amb = await run(s, d, 'abc')
    assert.equal(amb.code, 2)
    assert.match(amb.err, /matches several requests \(abc12345, abc99999\)/)
    const byPrefix = await run(s, doctorDeps({ 'http://127.0.0.1:4903/': { status: 200 }, [PREVIEW]: { status: 200 } }), 'zzz')
    assert.match(byPrefix.out, /^Request zzz00001/)
    const single = seed([live])
    assert.match((await run(single, doctorDeps({}))).out, /^Request abc12345/)
  })

  it('no tracked request: says so and exits 1', async () => {
    const s = seed([])
    const r = await run(s, doctorDeps({}))
    assert.equal(r.code, 1)
    assert.match(r.out, /No tracked requests/)
  })

  it('is listed in the help text', async () => {
    const f = fakes(setup().env)
    await main(['--help'], f.deps)
    assert.match(f.out, /doctor \[item-id\]/)
  })
})

describe('doctor with a preview domain', () => {
  const HOST = 'nooted-aaaaaaaaaaaaaaaaaaaaaaaaaa.example.com'
  function seed(requests: Partial<TrackedRequest>[]) {
    const dir = mkdtempSync(join(tmpdir(), 'cred-'))
    const credentialsFile = join(dir, 'tunnel.json')
    writeFileSync(credentialsFile, JSON.stringify({ TunnelID: '0b5c6f2a-1d3e-4a7b-9c8d-2e4f6a8b0c1d', TunnelSecret: 'c2VjcmV0' }))
    const s = setup({ previewDomain: { domain: 'example.com', credentialsFile } })
    const store = createStateStore(join(defaultPaths(s.env).stateDir, 'state.json'))
    store.load()
    for (const r of requests) store.put(request(r))
    store.save()
    return s
  }
  const none = () => new Response('x', { status: 404, headers: { 'x-nooted-router': 'no-preview' } })
  async function run(s: ReturnType<typeof setup>, answer: (url: string) => Response | Error) {
    const f = fakes(s.env)
    const probed: string[] = []
    f.deps.doctor = {
      fetch: (async (url: string) => {
        probed.push(url)
        const a = url.startsWith('http://127.0.0.1') ? new Response('ok') : answer(url)
        if (a instanceof Error) throw a
        return a
      }) as unknown as typeof fetch,
      runnerProcess: () => ({ running: true }),
      exists: () => true,
      tail: (path) => [`from ${path}`],
    }
    const code = await main(['doctor', '--config', s.configFile], f.deps)
    return { code, out: f.out, probed }
  }
  const live = { itemId: 'abc12345', phase: 'review' as const, slot: 3, worktreePath: '/wt/abc', previewUrl: `https://${HOST}`, previewHost: HOST }
  const unused = (url: string) => !url.includes(HOST)

  it('passes when an unused name reaches a runner and the preview answers', async () => {
    const r = await run(seed([live]), (url) => (unused(url) ? none() : new Response('app')))
    assert.equal(r.code, 0)
    assert.match(r.out, /^PASS  preview domain: an unused name under example\.com reaches a Nooted runner/m)
    assert.ok(r.probed.some((u) => /^https:\/\/nooted-[a-z2-7]{26}\.example\.com\/$/.test(u) && unused(u)))
  })

  it('says what is wrong with the domain and shows the shared tunnel log', async () => {
    const r = await run(seed([live]), () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }))
    assert.equal(r.code, 1)
    assert.match(r.out, /^FAIL  preview domain: \*\.example\.com does not resolve.*0b5c6f2a.*cfargotunnel\.com/m)
    assert.match(r.out, /^  from .*preview-domain\/tunnel\.log/m)
    assert.doesNotMatch(r.out, /c2VjcmV0|tunnel\.json/)
  })

  it('tells a missing route from a dead dev server', async () => {
    const missing = await run(seed([live]), () => none())
    assert.match(missing.out, /^FAIL  preview URL: .* a Nooted runner answered that it has no preview there/m)
    const down = await run(seed([live]), (url) => (unused(url) ? none() : new Response('x', { status: 502, headers: { 'x-nooted-router': 'unavailable' } })))
    assert.match(down.out, /^FAIL  preview URL: .* could not reach the dev server/m)
  })

  it('checks the domain with no tracked request', async () => {
    const r = await run(seed([]), () => none())
    assert.equal(r.code, 0)
    assert.match(r.out, /No tracked requests[\s\S]*PASS  preview domain/)
    assert.equal((await run(seed([]), () => new Response('error code: 1033', { status: 530 }))).code, 1)
  })
})

describe('repos listed by address', () => {
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const g = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim()

  /** A config naming one address: a bare repo with committed runner settings, or one that does not exist. */
  function byAddress(exists = true) {
    const dir = mkdtempSync(join(tmpdir(), 'cli-addr-'))
    const remote = join(dir, 'shop.git')
    if (exists) {
      g(dir, 'init', '-q', '--bare', '-b', 'main', remote)
      g(dir, 'clone', '-q', remote, 'mate')
      const mate = join(dir, 'mate')
      mkdirSync(join(mate, '.nooted'))
      writeFileSync(join(mate, '.nooted', 'runner.yml'), `url: ${ORIGIN}\nproject: p1\n`)
      g(mate, 'add', '-A')
      g(mate, 'commit', '-qm', 'init')
      g(mate, 'push', '-q', 'origin', 'main')
    }
    const address = `file://${remote}`
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'cfg'), XDG_STATE_HOME: join(dir, 'state') }
    const configFile = join(dir, 'config.json')
    writeFileSync(configFile, JSON.stringify({ repos: [address], origins: [ORIGIN], pollIntervalMs: 20 }))
    const reposDir = join(defaultPaths(env).stateDir, 'repos')
    return { dir, address, env, configFile, reposDir }
  }

  /** The fakes with the real project registry. */
  const realProjects = (env: NodeJS.ProcessEnv) => {
    const f = fakes(env)
    delete f.deps.listProjects
    return f
  }

  it('run clones before the banner, and Ctrl-C during a clone exits without polling', async () => {
    const s = setup()
    const f = fakes(s.env)
    const inner = f.deps.createRuntime
    f.deps.createRuntime = async (c, o) => ({ ...(await inner(c, o)), cloneRepos: async (say) => say('Cloning x…') })
    assert.equal(await main(['run', '--config', s.configFile], f.deps), 0)
    assert.ok(f.out.indexOf('Cloning x…') < f.out.indexOf('nooted-runner started'))

    const stuck = fakes(s.env, async (_s, calls) => void calls.push('run'))
    const base = stuck.deps.createRuntime
    let cloning = false
    stuck.deps.createRuntime = async (c, o) => ({
      ...(await base(c, o)),
      cloneRepos: (_say, signal) => {
        cloning = true
        return new Promise<void>((r) => signal.addEventListener('abort', () => r()))
      },
    })
    const done = main(['run', '--config', s.configFile], stuck.deps)
    for (let i = 0; i < 100 && !cloning; i++) await new Promise((r) => setTimeout(r, 10))
    stuck.fire()
    assert.equal(await done, 0)
    assert.ok(!stuck.calls.includes('run'))
    assert.ok(stuck.calls.includes('close'))
  })

  it('run keeps running when every clone fails', async () => {
    const s = byAddress(false)
    const f = realProjects(s.env)
    f.deps.createRuntime = createRuntime
    let exited = false
    const done = main(['run', '--config', s.configFile], f.deps).finally(() => (exited = true))
    try {
      for (let i = 0; i < 300 && !f.out.includes('started'); i++) await new Promise((r) => setTimeout(r, 10))
      await new Promise((r) => setTimeout(r, 200))
      assert.equal(exited, false, f.err)
      assert.match(f.out, /WARN .*could not clone/)
      assert.match(f.out, /started: 0 projects/)
    } finally {
      f.fire()
    }
    assert.equal(await done, 0)
  })

  it('adopt and login never clone, and say the repo is not cloned yet', async () => {
    const s = byAddress()
    const f = realProjects(s.env)
    assert.equal(await main(['adopt', 'x', '--config', s.configFile], f.deps), 2)
    assert.equal(await main(['login', 'p1', '--config', s.configFile], f.deps), 1)
    assert.equal(f.err.split(`${s.address}: not cloned yet`).length, 3)
    assert.ok(!existsSync(s.reposDir))
  })

  it('init refuses a repo listed by address, by address, name or project id, and writes nothing', async () => {
    const s = byAddress()
    const f = realProjects(s.env)
    let inits = 0
    f.deps.runInit = async () => (inits++, 0)
    const init = async (key: string) => {
      f.err = ''
      assert.equal(await main(['init', key, '--config', s.configFile], f.deps), 1)
      return f.err
    }
    const refusal = /init` writes nothing there.*checkout of your own, listed by path.*by hand/s
    assert.match(await init(s.address), refusal)
    assert.match(await init('shop'), refusal)
    assert.match(await init('p1'), /not in the config.*not cloned yet/s)
    assert.ok(!existsSync(s.reposDir))
    const runtime = await createRuntime(loadConfig(s.configFile), { dryRun: true, env: s.env })
    await runtime.cloneRepos(() => {}, new AbortController().signal)
    await runtime.close()
    assert.match(await init('p1'), refusal)
    assert.equal(inits, 0)
  })
})

describe('go-key', () => {
  const answer = (status: number) =>
    (async () =>
      new Response(JSON.stringify({ usage: { rolling: { status: 'ok', percent: 4, resetsAt: '2027-01-01T00:00:00Z' } } }), { status })) as typeof fetch
  const home = () => {
    const dir = mkdtempSync(join(tmpdir(), 'go-key-'))
    return { env: { XDG_CONFIG_HOME: dir } as NodeJS.ProcessEnv, file: join(dir, 'nooted-runner', 'opencode-go.key') }
  }
  async function goKey(env: NodeJS.ProcessEnv, typed: string, status = 200, args: string[] = []) {
    const f = fakes(env)
    f.deps.readSecret = async () => typed
    f.deps.fetch = answer(status)
    const code = await main(['go-key', ...args], f.deps)
    return { code, out: f.out, err: f.err }
  }

  it('saves a key that OpenCode takes, owner only, without saying it', async () => {
    const { env, file } = home()
    const r = await goKey(env, ' oc_sk_secret \n')
    assert.equal(r.code, 0)
    assert.match(r.out, /5 hours 4%/)
    assert.doesNotMatch(r.out + r.err, /oc_sk_secret/)
    assert.equal(readFileSync(file, 'utf8'), 'oc_sk_secret\n')
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal((await goKey(env, '', 200, ['remove'])).code, 0)
    assert.equal(existsSync(file), false)
  })

  it('saves nothing when the key is refused or empty', async () => {
    const { env, file } = home()
    for (const [typed, status] of [['oc_sk_bad', 401], ['oc_sk_bad', 403], ['  ', 200]] as const) {
      assert.equal((await goKey(env, typed, status)).code, 1)
      assert.equal(existsSync(file), false)
    }
  })

  it('saves a key that could not be tried', async () => {
    const { env, file } = home()
    const r = await goKey(env, 'oc_sk_offline', 500)
    assert.equal(r.code, 0)
    assert.match(r.out, /could not be tried/)
    assert.equal(existsSync(file), true)
  })

  it('takes no key as an argument, and does not repeat it', async () => {
    const { env, file } = home()
    const r = await goKey(env, '', 200, ['oc_sk_typed'])
    assert.equal(r.code, 2)
    assert.doesNotMatch(r.out + r.err, /oc_sk_typed/)
    assert.equal(existsSync(file), false)
  })
})
