import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createRedactor, redactingSink } from './log.ts'
import { createSpawner, shell, startShell, type RunningProcess, type Spawner } from './spawn.ts'

const cwd = process.cwd()
const spawner = createSpawner({ killGraceMs: 500 })

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
async function waitDead(pid: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (!alive(pid)) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

describe('real spawner', () => {
  it('runs a command, capturing output and stdin', async () => {
    const r = await spawner.run('sh', ['-c', 'cat; echo err >&2; exit 3'], { cwd, input: 'hello' })
    assert.equal(r.code, 3)
    assert.equal(r.stdout, 'hello')
    assert.equal(r.stderr, 'err\n')
    assert.equal(r.timedOut, false)
  })

  it('passes env as given and redacts secrets in logged output', async () => {
    const lines: string[] = []
    const sink = redactingSink({ write: (c) => lines.push(c) }, createRedactor(() => ['hunter2-secret']))
    const r = await shell(spawner, 'echo $TOKEN', { cwd, env: { PATH: process.env.PATH, TOKEN: 'hunter2-secret' }, logTo: sink })
    assert.equal(r.stdout, 'hunter2-secret\n')
    assert.equal(lines.join(''), '[redacted]\n')
  })

  it('kills the whole process group including grandchildren', async () => {
    let out = ''
    const p = startShell(spawner, 'sleep 30 & echo $!; wait', { cwd, logTo: { write: (c) => (out += c) } })
    for (let i = 0; i < 100 && !out.includes('\n'); i++) await new Promise((r) => setTimeout(r, 20))
    const child = Number(out.trim())
    assert.ok(child > 0 && alive(child))
    await p.kill()
    assert.ok(await waitDead(child), 'grandchild still alive')
    assert.ok(!alive(p.pid))
  })

  it('kills a SIGTERM-ignoring group after the grace period', async () => {
    const p = startShell(spawner, "trap '' TERM; sleep 30 & wait", { cwd })
    await new Promise((r) => setTimeout(r, 200))
    await p.kill()
    const { signal } = await p.exited
    assert.equal(signal, 'SIGKILL')
  })

  it('times out, kills and reports', async () => {
    const t = Date.now()
    const r = await shell(spawner, 'sleep 30', { cwd, timeoutMs: 200 })
    assert.equal(r.timedOut, true)
    assert.equal(r.code, -1)
    assert.ok(Date.now() - t < 5000)
  })

  it('rejects when the binary does not exist', async () => {
    await assert.rejects(spawner.run('definitely-not-a-binary', [], { cwd }))
  })
})

describe('fake spawner', () => {
  it('can be substituted', async () => {
    const calls: string[] = []
    const fake: Spawner = {
      async run(cmd, args) {
        calls.push([cmd, ...args].join(' '))
        return { code: 0, stdout: 'ok', stderr: '', signal: null, timedOut: false }
      },
      start(cmd): RunningProcess {
        calls.push(`start ${cmd}`)
        return { pid: 1, exited: Promise.resolve({ code: 0, signal: null }), kill: async () => {} }
      },
    }
    const r = await shell(fake, 'echo hi', { cwd })
    assert.equal(r.stdout, 'ok')
    startShell(fake, 'x', { cwd })
    assert.deepEqual(calls, ['sh -c echo hi', 'start sh'])
  })
})
