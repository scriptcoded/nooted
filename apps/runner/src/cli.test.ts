import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { NeedsLoginError, authFileFor } from './auth.ts'
import { NoUsableOriginError } from './orchestrator.ts'
import { originSlug } from './origin.ts'
import { compactEcho, main, preflight, REQUIRED_BINARIES, type CliDeps, type CliProject } from './cli.ts'
import { defaultPaths } from './config.ts'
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
