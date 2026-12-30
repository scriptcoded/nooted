import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { describe, it } from 'node:test'
import type { Logger } from './log.ts'
import { agentEnv } from './agent.ts'
import { commandEnv, createPreviewRunner, describeFailedCheck, createSlotAllocator, isolationEnv, SlotsExhaustedError } from './procs.ts'
import { createSpawner } from './spawn.ts'

const cwd = process.cwd()
const log: Logger = { info() {}, warn() {}, error() {}, forRequest: () => ({ write() {} }) }
const runner = createPreviewRunner({ spawner: createSpawner({ killGraceMs: 500 }), log })
const sink = { write() {} }

describe('slots', () => {
  it('hands out lowest free, releases, exhausts, reserves', () => {
    const a = createSlotAllocator({ portBase: 4900, portCount: 3 })
    assert.deepEqual(a.allocate(), { slot: 0, port: 4900 })
    assert.deepEqual(a.allocate(), { slot: 1, port: 4901 })
    a.release(0)
    assert.deepEqual(a.allocate(), { slot: 0, port: 4900 })
    assert.deepEqual(a.reserve(2), { slot: 2, port: 4902 })
    assert.throws(() => a.allocate(), SlotsExhaustedError)
    assert.throws(() => a.reserve(3), RangeError)
    a.release(1)
    assert.equal(a.allocate().slot, 1)
  })
})

describe('isolationEnv', () => {
  it('merges manifest env with NOOTED_* winning', () => {
    assert.deepEqual(isolationEnv({ slot: 2, port: 4902, itemId: 'abc', manifestEnv: { X: '1', NOOTED_PORT: 'nope' } }), {
      X: '1',
      NOOTED_PORT: '4902',
      NOOTED_SLOT: '2',
      NOOTED_ITEM: 'abc',
    })
  })
})

describe('checks and steps', () => {
  it('reports failed check names', async () => {
    const failed = await runner.runChecks(
      [
        { name: 'ok', check: 'true' },
        { name: 'bad', check: 'echo out-line; echo err-line >&2; exit 3' },
      ],
      cwd,
      process.env,
    )
    assert.equal(failed.length, 1)
    assert.equal(failed[0]!.name, 'bad')
    assert.equal(failed[0]!.check, 'echo out-line; echo err-line >&2; exit 3')
    assert.equal(failed[0]!.code, 3)
    assert.match(failed[0]!.output, /out-line/)
    assert.match(failed[0]!.output, /err-line/)
  })
  it('keeps only the last 20 lines of a failing check output', async () => {
    const failed = await runner.runChecks([{ name: 'noisy', check: 'seq 1 100; exit 1' }], cwd, process.env)
    const lines = failed[0]!.output.split('\n')
    assert.equal(lines.length, 20)
    assert.equal(lines[0], '81')
    assert.equal(lines[19], '100')
  })
  it('describes a failed check with the command and indented output', () => {
    assert.equal(
      describeFailedCheck({ name: 'postgres', check: 'pg_isready', code: 1, output: 'no response\nfoo' }),
      'Required service check "postgres" failed (exit 1): pg_isready\n  no response\n  foo',
    )
    assert.equal(describeFailedCheck({ name: 'x', check: 'c', code: 2, output: '' }), 'Required service check "x" failed (exit 2): c')
  })
  it('runs a step with env and times out', async () => {
    const chunks: string[] = []
    const r = await runner.runStep('echo $NOOTED_ITEM', cwd, { PATH: process.env.PATH, NOOTED_ITEM: 'i1' }, { write: (c) => chunks.push(c) }, 5000)
    assert.equal(r.code, 0)
    assert.equal(chunks.join(''), 'i1\n')
    const t = await runner.runStep('sleep 30', cwd, process.env, sink, 100)
    assert.equal(t.timedOut, true)
  })
})

describe('waitReady', () => {
  it('succeeds against a real server (404 counts as ready)', async () => {
    const server = createServer((_req, res) => res.writeHead(404).end())
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    try {
      await runner.waitReady({ port: (server.address() as AddressInfo).port, path: '/x', timeoutSeconds: 5, intervalMs: 20 })
    } finally {
      server.close()
    }
  })

  it('treats 5xx as not ready and times out (fake clock)', async () => {
    let t = 0
    let calls = 0
    await assert.rejects(
      runner.waitReady({
        port: 1,
        timeoutSeconds: 2,
        fetch: async () => (calls++, { status: 503 }),
        sleep: async (ms) => void (t += ms),
        now: () => t,
        intervalMs: 500,
      }),
      /did not answer .* within 2s/,
    )
    assert.equal(calls, 5)
  })

  it('becomes ready once the server starts answering', async () => {
    let n = 0
    await runner.waitReady({
      port: 1,
      timeoutSeconds: 10,
      fetch: async () => {
        if (++n < 3) throw new Error('ECONNREFUSED')
        return { status: 200 }
      },
      sleep: async () => {},
    })
    assert.equal(n, 3)
  })

  it('aborts early when the process exits, with the exit code', async () => {
    const proc = runner.startServer('exit 7', cwd, process.env, sink)
    await proc.exited
    await assert.rejects(
      runner.waitReady({ port: 1, timeoutSeconds: 30, process: proc, fetch: async () => { throw new Error('refused') }, sleep: async () => {} }),
      /exit code 7/,
    )
  })
})

describe('startServer', () => {
  it('kill reaps grandchildren', async () => {
    const out: string[] = []
    const proc = runner.startServer('sleep 30 & echo $!; wait', cwd, process.env, { write: (c) => out.push(c) })
    for (let i = 0; i < 50 && !out.join('').includes('\n'); i++) await new Promise((r) => setTimeout(r, 50))
    const gc = Number(out.join('').trim())
    assert.ok(gc > 0)
    process.kill(gc, 0)
    await proc.kill()
    let dead = false
    for (let i = 0; i < 50 && !dead; i++) {
      try {
        process.kill(gc, 0)
        await new Promise((r) => setTimeout(r, 50))
      } catch {
        dead = true
      }
    }
    assert.ok(dead)
  })
})

describe('Claude credentials', () => {
  const names = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']
  const base = { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'a', ANTHROPIC_API_KEY: 'b', ANTHROPIC_AUTH_TOKEN: 'c' }
  const isolation = { slot: 1, port: 4901, itemId: 'r1' }

  it('are not given to preview commands', () => {
    const env = commandEnv(isolationEnv(isolation), base)
    for (const name of names) assert.equal(env[name], undefined, name)
    assert.equal(env.PATH, '/bin')
    assert.equal(base.ANTHROPIC_API_KEY, 'b')
  })

  it('are passed when the manifest sets one itself', () => {
    const env = commandEnv(isolationEnv({ ...isolation, manifestEnv: { ANTHROPIC_API_KEY: 'from-manifest' } }), base)
    assert.equal(env.ANTHROPIC_API_KEY, 'from-manifest')
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined)
  })
})

describe('NOOTED_PREVIEW_HOST', () => {
  it('is the runner\'s to set', () => {
    const base = { slot: 1, port: 4901, itemId: 'r1', manifestEnv: { NOOTED_PREVIEW_HOST: 'from-manifest' } }
    assert.ok(!('NOOTED_PREVIEW_HOST' in isolationEnv(base)))
    assert.equal(isolationEnv({ ...base, previewHost: 'a.example.com' }).NOOTED_PREVIEW_HOST, 'a.example.com')
    assert.ok(!('NOOTED_PREVIEW_HOST' in commandEnv(isolationEnv(base), { NOOTED_PREVIEW_HOST: 'inherited' })))
    assert.ok(!('NOOTED_PREVIEW_HOST' in agentEnv({ NOOTED_PREVIEW_HOST: 'inherited' })))
    assert.equal(agentEnv({}, { NOOTED_PREVIEW_HOST: 'a.example.com' }).NOOTED_PREVIEW_HOST, 'a.example.com')
  })
})
