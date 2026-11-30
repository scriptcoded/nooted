import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { TurnInput, TurnResult } from './agent.ts'
import type { ProjectConfig } from './config.ts'
import { runInit, summarizeCommand, type InitDeps, type InitProject } from './init.ts'
import { createSlotAllocator } from './procs.ts'
import { createSpawner } from './spawn.ts'

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString()

function repoFixture() {
  const repo = mkdtempSync(join(tmpdir(), 'init-'))
  git(repo, 'init', '-q')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init')
  writeFileSync(join(repo, 'README.md'), 'hello\n')
  git(repo, 'add', '.')
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'readme')
  const project: ProjectConfig = { id: 'p1', repo, remote: 'origin' }
  return { repo, project }
}

const MANIFEST = `start: node server.js\nready:\n  path: /\n  timeoutSeconds: 5\ninstall: pnpm install\nsetup: node setup.js\nteardown: node teardown.js\n`

type Harness = { deps: InitDeps; said: string[]; events: string[] }

function harness(repo: string, opts: { turn: (i: TurnInput) => Promise<TurnResult> | TurnResult; ready?: 'ok' | 'fail'; stepFails?: string }): Harness {
  const events: string[] = []
  const said: string[] = []
  const slots = createSlotAllocator({ portBase: 4900, portCount: 3 })
  const deps: InitDeps = {
    runTurn: async (i) => opts.turn(i),
    spawner: createSpawner(),
    worktrees: {
      uniqueBranch: async ({ branch }) => branch,
      create: async ({ branch }) => {
        events.push(`create ${branch}`)
        return { path: '/tmp/wt-fake' }
      },
      remove: async ({ branch, force }) => void events.push(`remove ${branch} force=${force}`),
    },
    slots,
    preview: {
      runChecks: async () => [],
      runStep: async (cmd, cwd, env) => {
        events.push(`step ${cmd} cwd=${cwd} slot=${env.NOOTED_SLOT} port=${env.NOOTED_PORT}`)
        const failed = opts.stepFails === cmd
        return { code: failed ? 3 : 0, stdout: '', stderr: '', signal: null, timedOut: false }
      },
      startServer: () => {
        events.push('start')
        return { pid: 1, exited: new Promise(() => {}), kill: async () => void events.push('kill') }
      },
      waitReady: async () => {
        events.push('waitReady')
        if (opts.ready === 'fail') throw new Error('Dev server did not answer http://127.0.0.1:4900/ within 5s')
      },
    },
    logger: { forRequest: () => ({ write() {} }) },
    say: (l) => void said.push(l),
    logDir: '/var/log/nooted-runner',
    turnTimeoutMs: 1000,
    randomId: () => 'abcd1234-0000',
  }
  assert.ok(repo)
  return { deps, said, events }
}

const RUNNER_YML = (url = 'https://nooted.example', project = 'p1') => `url: ${url}\nproject: ${project}\n`
const withOrigin = (project: ProjectConfig): InitProject => ({ id: project.id, repo: project.repo, origin: 'https://nooted.example' })
const writeAll = (repo: string, runner: string) => {
  mkdirSync(join(repo, '.nooted'), { recursive: true })
  writeFileSync(join(repo, '.nooted/preview.yml'), MANIFEST)
  writeFileSync(join(repo, 'NOOTED.md'), '# guidance\n')
  writeFileSync(join(repo, '.nooted/runner.yml'), runner)
}

const okTurn = (text = 'wrote files'): TurnResult => ({ ok: true, text, costUsd: 0, sessionId: 's' })

describe('runInit', () => {
  it('writes, validates, reports ready and always tears down', async () => {
    const { repo, project } = repoFixture()
    let input: TurnInput | undefined
    const h = harness(repo, {
      turn: (i) => {
        input = i
        mkdirSync(join(repo, '.nooted'), { recursive: true })
        writeFileSync(join(repo, '.nooted/preview.yml'), MANIFEST)
        writeFileSync(join(repo, 'NOOTED.md'), '# guidance\n')
        return okTurn()
      },
    })
    assert.equal(await runInit(h.deps, project), 0)
    assert.equal(input?.phase, 'init')
    assert.equal(input?.cwd, repo)
    assert.equal(input?.toolUrl, undefined)
    assert.deepEqual(h.events, [
      'create nooted/init-check-abcd1234',
      'step pnpm install cwd=/tmp/wt-fake slot=0 port=4900',
      'step node setup.js cwd=/tmp/wt-fake slot=0 port=4900',
      'start',
      'waitReady',
      'kill',
      'step node teardown.js cwd=/tmp/wt-fake slot=0 port=4900',
      'remove nooted/init-check-abcd1234 force=true',
    ])
    assert.ok(h.said.some((l) => /^Ready/.test(l)))
    assert.ok(h.said.some((l) => /commit them yourself/.test(l)))
    assert.deepEqual(h.deps.slots.inUse(), [])
    assert.equal(git(repo, 'log', '--oneline').trim().split('\n').length, 2, 'nothing was committed')
  })

  it('fails without validating when the agent changed any other file', async () => {
    const { repo, project } = repoFixture()
    const h = harness(repo, {
      turn: () => {
        mkdirSync(join(repo, '.nooted'), { recursive: true })
        writeFileSync(join(repo, '.nooted/preview.yml'), MANIFEST)
        writeFileSync(join(repo, 'README.md'), 'tampered\n')
        writeFileSync(join(repo, 'extra.txt'), 'x')
        return okTurn()
      },
    })
    assert.notEqual(await runInit(h.deps, project), 0)
    assert.deepEqual(h.events, [])
    const text = h.said.join('\n')
    assert.match(text, /README\.md/)
    assert.match(text, /extra\.txt/)
    assert.doesNotMatch(text, /!!!\s+\.nooted/)
    assert.equal(git(repo, 'diff', '--stat').includes('README.md'), true, 'the change is left in place')
  })

  it('notices a further edit of a file that was already dirty', async () => {
    const { repo, project } = repoFixture()
    writeFileSync(join(repo, 'README.md'), 'user edit\n')
    const h = harness(repo, {
      turn: () => {
        writeFileSync(join(repo, 'README.md'), 'agent edit on top\n')
        return okTurn()
      },
    })
    assert.notEqual(await runInit(h.deps, project), 0)
    assert.match(h.said.join('\n'), /README\.md/)
  })

  it('ignores files that were already dirty and untouched', async () => {
    const { repo, project } = repoFixture()
    writeFileSync(join(repo, 'wip.txt'), 'mine\n')
    const h = harness(repo, {
      turn: () => {
        mkdirSync(join(repo, '.nooted'), { recursive: true })
        writeFileSync(join(repo, '.nooted/preview.yml'), 'start: node s.js\n')
        return okTurn()
      },
    })
    assert.equal(await runInit(h.deps, project), 0)
  })

  it('reports an invalid manifest verbatim and starts no preview', async () => {
    const { repo, project } = repoFixture()
    const h = harness(repo, {
      turn: () => {
        mkdirSync(join(repo, '.nooted'), { recursive: true })
        writeFileSync(join(repo, '.nooted/preview.yml'), 'install: pnpm install\nbogus: 1\n')
        return okTurn()
      },
    })
    assert.notEqual(await runInit(h.deps, project), 0)
    assert.deepEqual(h.events, [])
    assert.match(h.said.join('\n'), /Invalid \.nooted\/preview\.yml: .*unknown field bogus.*start is required|Invalid \.nooted\/preview\.yml: .*start is required.*unknown field bogus/)
  })

  it('reports not ready with the log location and still tears down', async () => {
    const { repo, project } = repoFixture()
    const h = harness(repo, {
      ready: 'fail',
      turn: () => {
        mkdirSync(join(repo, '.nooted'), { recursive: true })
        writeFileSync(join(repo, '.nooted/preview.yml'), MANIFEST)
        return okTurn()
      },
    })
    assert.notEqual(await runInit(h.deps, project), 0)
    const text = h.said.join('\n')
    assert.match(text, /did not become ready/)
    assert.match(text, /\/var\/log\/nooted-runner\/init\/preview\.log/)
    assert.match(text, /Not ready/)
    assert.deepEqual(h.events.slice(-3), ['kill', 'step node teardown.js cwd=/tmp/wt-fake slot=0 port=4900', 'remove nooted/init-check-abcd1234 force=true'])
    assert.deepEqual(h.deps.slots.inUse(), [])
  })

  it('stops at a failing step, tears down without starting the server', async () => {
    const { repo, project } = repoFixture()
    const h = harness(repo, {
      stepFails: 'pnpm install',
      turn: () => {
        mkdirSync(join(repo, '.nooted'), { recursive: true })
        writeFileSync(join(repo, '.nooted/preview.yml'), MANIFEST)
        return okTurn()
      },
    })
    assert.notEqual(await runInit(h.deps, project), 0)
    assert.ok(!h.events.includes('start'))
    assert.equal(h.events.at(-1), 'remove nooted/init-check-abcd1234 force=true')
    assert.match(h.said.join('\n'), /install step failed \(exit code 3\)/)
  })

  it('tears down when interrupted', async () => {
    const { repo, project } = repoFixture()
    const abort = new AbortController()
    const h = harness(repo, {
      turn: () => {
        mkdirSync(join(repo, '.nooted'), { recursive: true })
        writeFileSync(join(repo, '.nooted/preview.yml'), MANIFEST)
        return okTurn()
      },
    })
    h.deps.signal = abort.signal
    h.deps.preview.waitReady = async () => {
      abort.abort()
      await new Promise(() => {})
    }
    assert.notEqual(await runInit(h.deps, project), 0)
    assert.equal(h.events.at(-1), 'remove nooted/init-check-abcd1234 force=true')
    assert.ok(h.events.includes('kill'))
  })

  it('reports a failed agent turn', async () => {
    const { repo, project } = repoFixture()
    const h = harness(repo, { turn: () => ({ ok: false, reason: 'timeout', message: 'turn exceeded 1000 ms', costUsd: 0 }) })
    assert.notEqual(await runInit(h.deps, project), 0)
    assert.match(h.said.join('\n'), /turn failed \(timeout\)/)
    assert.deepEqual(h.events, [])
  })

  describe('.nooted/runner.yml', () => {
    it('accepts all three files; trusted url prints no notice; prompt documents the schema', async () => {
      const { repo, project } = repoFixture()
      let input: TurnInput | undefined
      const h = harness(repo, { turn: (i) => ((input = i), writeAll(repo, RUNNER_YML()), okTurn()) })
      h.deps.trustedOrigins = ['https://nooted.example']
      assert.equal(await runInit(h.deps, withOrigin(project)), 0)
      const text = h.said.join('\n')
      assert.doesNotMatch(text, /NOT in the runner's trusted origins/)
      assert.match(text, /\.nooted\/runner\.yml/)
      assert.match(text, /committed default branch/)
      for (const k of ['url:', 'project: p1', 'model', 'costLimitUsd', 'protectedPaths', 'remote', 'https://nooted.example', 'committed to the repo\'s default branch', '`origins`']) {
        assert.ok(input?.prompt.includes(k), `prompt mentions ${k}`)
      }
      assert.match(input!.prompt, /Do NOT invent model, costLimitUsd or protectedPaths/)
    })

    it('prints the add-to-origins line for an untrusted url without failing', async () => {
      const { repo, project } = repoFixture()
      const h = harness(repo, { turn: () => (writeAll(repo, RUNNER_YML()), okTurn()) })
      h.deps.trustedOrigins = ['https://other.example']
      assert.equal(await runInit(h.deps, withOrigin(project)), 0)
      const text = h.said.join('\n')
      assert.match(text, /not in the runner's trusted origins|NOT in the runner's trusted origins/)
      assert.match(text, /!!!\s+- https:\/\/nooted\.example/)
    })

    it('fails on an invalid runner.yml without starting a preview', async () => {
      const { repo, project } = repoFixture()
      const h = harness(repo, { turn: () => (writeAll(repo, RUNNER_YML() + 'bogus: 1\n'), okTurn()) })
      assert.equal(await runInit(h.deps, withOrigin(project)), 1)
      assert.deepEqual(h.events, [])
      assert.match(h.said.join('\n'), /\.nooted\/runner\.yml: unknown key "bogus"/)
    })

    it('warns when url or project differ from the ones passed in', async () => {
      const { repo, project } = repoFixture()
      const h = harness(repo, { turn: () => (writeAll(repo, RUNNER_YML('https://evil.example', 'zzz')), okTurn()) })
      assert.equal(await runInit(h.deps, withOrigin(project)), 0)
      const text = h.said.join('\n')
      assert.match(text, /url https:\/\/evil\.example but .* https:\/\/nooted\.example/)
      assert.match(text, /project zzz but .* p1/)
    })

    it('still flags an unexpected extra file', async () => {
      const { repo, project } = repoFixture()
      const h = harness(repo, { turn: () => (writeAll(repo, RUNNER_YML()), writeFileSync(join(repo, 'extra.txt'), 'x'), okTurn()) })
      assert.equal(await runInit(h.deps, withOrigin(project)), 1)
      assert.match(h.said.join('\n'), /!!!\s+extra\.txt/)
      assert.doesNotMatch(h.said.join('\n'), /!!!\s+\.nooted\/runner\.yml/)
    })

    it('reports a modified already committed runner.yml', async () => {
      const { repo, project } = repoFixture()
      mkdirSync(join(repo, '.nooted'), { recursive: true })
      writeFileSync(join(repo, '.nooted/runner.yml'), RUNNER_YML())
      git(repo, 'add', '.')
      git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'settings')
      const h = harness(repo, { turn: () => (writeAll(repo, RUNNER_YML() + 'model: opus\n'), okTurn()) })
      assert.equal(await runInit(h.deps, withOrigin(project)), 0)
      assert.match(h.said.join('\n'), /modified the already committed \.nooted\/runner\.yml/)
    })
  })
  describe('operator feedback', () => {
    const writeManifest = (repo: string, text = MANIFEST) => {
      mkdirSync(join(repo, '.nooted'), { recursive: true })
      writeFileSync(join(repo, '.nooted/preview.yml'), text)
    }

    it('announces the agent run with the log path, then heartbeats until the turn ends', async () => {
      const { repo, project } = repoFixture()
      let clock = 1_000_000
      const ticks: Array<() => void> = []
      let stopped = false
      let ms = 0
      const h = harness(repo, {
        turn: async () => {
          writeManifest(repo)
          assert.equal(h.said[1]!.startsWith('Running the agent in '), true, 'announced before the turn')
          clock += 15_000
          ticks.forEach((t) => t())
          clock += 30_000
          ticks.forEach((t) => t())
          clock += 45_000
          ticks.forEach((t) => t())
          return okTurn()
        },
      })
      h.deps.now = () => clock
      h.deps.startTicker = (fn, interval) => {
        ms = interval
        ticks.push(fn)
        return () => {
          stopped = true
          ticks.length = 0
        }
      }
      assert.equal(await runInit(h.deps, project), 0)
      assert.equal(ms, 15_000)
      assert.ok(stopped, 'ticker stopped when the turn ended')
      const agentLog = '/var/log/nooted-runner/init/agent.log'
      assert.equal(h.said[1], `Running the agent in ${repo} (this usually takes 1-5 minutes). Log: ${agentLog}`)
      const beats = h.said.filter((l) => l.includes('agent still working'))
      assert.deepEqual(beats, ['  ...agent still working (15s)', '  ...agent still working (45s)', '  ...agent still working (1m30s)'])
      const lastBeat = h.said.lastIndexOf(beats[2]!)
      assert.ok(h.said.findIndex((l) => l.startsWith('Creating a throwaway worktree')) > lastBeat, 'no heartbeat after the turn')
    })

    it('stops the heartbeat when the turn throws', async () => {
      const { repo, project } = repoFixture()
      let stopped = false
      const h = harness(repo, { turn: () => Promise.reject(new Error('boom')) })
      h.deps.startTicker = () => () => void (stopped = true)
      await assert.rejects(runInit(h.deps, project), /boom/)
      assert.ok(stopped)
    })

    it('prints one marker per validation phase, in order', async () => {
      const { repo, project } = repoFixture()
      const h = harness(repo, { turn: () => (writeManifest(repo, MANIFEST + 'requires:\n  - { name: db, check: "true" }\n'), okTurn()) })
      assert.equal(await runInit(h.deps, project), 0)
      const markers = [
        /^Creating a throwaway worktree\.\.\./,
        /^Running requires checks\.\.\./,
        /^Running install: pnpm install\.\.\./,
        /^Running setup: node setup\.js\.\.\./,
        /^Starting the dev server: node server\.js\.\.\./,
        /^Waiting for the preview to answer on port 4900 \(up to 5s\)\.\.\./,
        /^Tearing down\.\.\./,
      ]
      let at = -1
      for (const re of markers) {
        const i = h.said.findIndex((l, idx) => idx > at && re.test(l))
        assert.ok(i > at, `marker ${re} in order`)
        at = i
      }
    })

    it('shows the failing check command and output tail', async () => {
      const { repo, project } = repoFixture()
      const h = harness(repo, { turn: () => (writeManifest(repo, MANIFEST + 'requires:\n  - { name: postgres, check: "docker exec indexer-postgres pg_isready" }\n'), okTurn()) })
      h.deps.preview.runChecks = async () => [{ name: 'postgres', check: 'docker exec indexer-postgres pg_isready', code: 1, output: 'Error: no such container\nline two' }]
      assert.equal(await runInit(h.deps, project), 1)
      const text = h.said.join('\n')
      assert.match(text, /Required service check "postgres" failed \(exit 1\): docker exec indexer-postgres pg_isready\n  Error: no such container\n  line two/)
      assert.ok(!h.events.includes('start'))
    })

    it('tells the agent the remotes and the default remote', async () => {
      const { repo, project } = repoFixture()
      let input: TurnInput | undefined
      const h = harness(repo, { turn: (i) => ((input = i), writeAll(repo, RUNNER_YML()), okTurn()) })
      h.deps.listRemotes = async () => ['origin', 'upstream']
      assert.equal(await runInit(h.deps, { ...withOrigin(project), remote: 'upstream' }), 0)
      assert.match(input!.prompt, /The repository's remotes: origin, upstream\./)
      assert.match(input!.prompt, /uses the remote "upstream" by default/)
    })

    it('carries on without remotes when listing them fails', async () => {
      const { repo, project } = repoFixture()
      let input: TurnInput | undefined
      const h = harness(repo, { turn: (i) => ((input = i), writeManifest(repo), okTurn()) })
      h.deps.listRemotes = async () => {
        throw new Error('not a git repo')
      }
      assert.equal(await runInit(h.deps, project), 0)
      assert.match(h.said.join('\n'), /Could not list the git remotes \(not a git repo\)/)
      assert.doesNotMatch(input!.prompt, /The repository's remotes/)
      assert.match(input!.prompt, /uses the remote "origin" by default/)
    })

    it('lists the files left in place and the logs when validation fails', async () => {
      const { repo, project } = repoFixture()
      const h = harness(repo, { ready: 'fail', turn: () => (writeAll(repo, RUNNER_YML()), okTurn()) })
      assert.equal(await runInit(h.deps, withOrigin(project)), 1)
      const text = h.said.join('\n')
      const kept = text.split('\n').find((l) => l.startsWith('Left in place'))!
      assert.match(kept, /deliberately not removed/)
      for (const f of ['.nooted/preview.yml', 'NOOTED.md', '.nooted/runner.yml']) assert.ok(kept.includes(join(repo, f)), f)
      assert.match(text, /Logs: \/var\/log\/nooted-runner\/init \(agent\.log, preview\.log\)/)
    })

    it('lists only the files that exist', async () => {
      const { repo, project } = repoFixture()
      const h = harness(repo, { ready: 'fail', turn: () => (writeManifest(repo), okTurn()) })
      assert.equal(await runInit(h.deps, project), 1)
      const kept = h.said.find((l) => l.startsWith('Left in place'))!
      assert.ok(kept.includes('.nooted/preview.yml'))
      assert.ok(!kept.includes('NOOTED.md'))
      assert.ok(!kept.includes('runner.yml'))
    })
  })
})

describe('summarizeCommand', () => {
  it('shows one line of a script: skips comments and blanks, notes how much was cut', () => {
    assert.equal(summarizeCommand('pnpm install --frozen-lockfile'), 'pnpm install --frozen-lockfile')
    assert.equal(
      summarizeCommand('# borrow the main checkout .env\nMAIN="$(pwd)"\n\ncp "$MAIN/.env" .env\npnpm migrate\n'),
      'MAIN="$(pwd)" (+2 more lines)',
    )
    assert.equal(summarizeCommand('x'.repeat(150)).length, 100)
    assert.equal(summarizeCommand('   '), '')
  })
})
