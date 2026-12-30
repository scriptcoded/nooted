import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { Logger } from './log.ts'
import { createPreviewRouter } from './router.ts'
import { createSpawner } from './spawn.ts'
import { createNamedTunnelManager, createTunnelManager } from './tunnel.ts'

const log: Logger = { info() {}, warn() {}, error() {}, forRequest: () => ({ write() {} }) }

async function until(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 25))
  assert.ok(cond(), 'condition not met in time')
}

describe('tunnel manager', () => {
  it('reports the URL, restarts on exit with a new URL, and stops on close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tunnel-'))
    const counter = join(dir, 'count')
    const script = join(dir, 'fake-cloudflared')
    // First run prints URL one then exits; later runs print distinct URLs and stay up. Args are checked.
    writeFileSync(
      script,
      `#!/bin/sh
[ "$1 $2 $3 $4" = "tunnel --no-autoupdate --url http://127.0.0.1:4901" ] || { echo "bad args: $*" >&2; exit 9; }
n=$(cat "${counter}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${counter}"
echo "INF Requesting new quick Tunnel" >&2
echo "INF |  https://run-$n.trycloudflare.com  |" >&2
[ $n -eq 1 ] && exit 1
sleep 30
`,
    )
    chmodSync(script, 0o755)
    const urls: string[] = []
    const exits: (number | null)[] = []
    const mgr = createTunnelManager({ spawner: createSpawner({ killGraceMs: 500 }), log, binary: script, sleep: async () => {} })
    const h = mgr.open({ port: 4901, logSink: { write() {} }, onUrl: (u) => urls.push(u), onExit: (c) => exits.push(c) })
    await until(() => urls.length === 2)
    assert.deepEqual(urls, ['https://run-1.trycloudflare.com', 'https://run-2.trycloudflare.com'])
    assert.deepEqual(exits, [1])
    await h.close()
    await new Promise((r) => setTimeout(r, 200))
    assert.equal(urls.length, 2)
    assert.equal(exits.length, 1)
  })
})

describe('named tunnel manager', () => {
  const ID = '0b5c6f2a-1d3e-4a7b-9c8d-2e4f6a8b0c1d'

  function setup(script: (dir: string) => string) {
    const dir = mkdtempSync(join(tmpdir(), 'named-'))
    const binary = join(dir, 'fake-cloudflared')
    writeFileSync(binary, `#!/bin/sh\n${script(dir)}\n`)
    chmodSync(binary, 0o755)
    const router = createPreviewRouter()
    const output: string[] = []
    const warnings: string[] = []
    const mgr = createNamedTunnelManager({
      spawner: createSpawner({ killGraceMs: 500 }),
      log: { ...log, warn: (m) => void warnings.push(m) },
      router,
      tunnelId: ID,
      credentialsFile: '/secrets/tunnel.json',
      configFile: join(dir, 'state', 'empty.yml'),
      logSink: { write: (c) => void output.push(c) },
      logFile: '/logs/preview-domain/tunnel.log',
      binary,
      sleep: async () => {},
    })
    const lines = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean) : [])
    return { dir, router, mgr, output, lines, warnings }
  }

  const status = (port: number, host: string) =>
    new Promise<number>((resolve, reject) => {
      request({ host: '127.0.0.1', port, headers: { host }, agent: false }, (res) => (res.resume(), resolve(res.statusCode!)))
        .on('error', reject)
        .end()
    })

  const STAY = (dir: string) => `echo $$ >> "${dir}/pids"\necho "$@" >> "${dir}/args"\necho "token=$TUNNEL_TOKEN level=$TUNNEL_LOGLEVEL" >> "${dir}/env"\nexec sleep 30`

  it('stops the cloudflared of a runner that was killed, and nothing else', async () => {
    const t = setup(() => 'while :; do sleep 0.1; done')
    const configFile = join(t.dir, 'state', 'empty.yml')
    const running = (pid: number) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    mkdirSync(join(t.dir, 'state'))
    const start = (...args: string[]) => createSpawner({ killGraceMs: 500 }).start(join(t.dir, 'fake-cloudflared'), args, { cwd: t.dir })
    const other = start('tunnel', 'run', 'something-else')
    const left = start('tunnel', '--config', configFile, 'run', ID)
    try {
      // A process id that now belongs to something else.
      writeFileSync(`${configFile}.pid`, `${other.pid} 999999`)
      await t.mgr.start()
      await t.mgr.close()
      assert.ok(running(other.pid))
      assert.deepEqual(t.warnings, [])
      assert.equal(existsSync(`${configFile}.pid`), false, 'a clean stop leaves no record')

      const again = (runner: number) => {
        writeFileSync(`${configFile}.pid`, `${left.pid} ${runner}`)
        const warnings: string[] = []
        const router = createPreviewRouter()
        return { warnings, mgr: createNamedTunnelManager({ spawner: createSpawner({ killGraceMs: 500 }), log: { ...log, warn: (m) => void warnings.push(m) }, router, tunnelId: ID, credentialsFile: '/secrets/tunnel.json', configFile, logSink: { write() {} }, logFile: '/x', binary: join(t.dir, 'fake-cloudflared') }) }
      }
      const live = again(process.pid) // its runner still runs
      await live.mgr.start()
      await live.mgr.close()
      assert.ok(running(left.pid))
      assert.match(live.warnings.join(), /Another runner/)

      const dead = again(999999)
      await dead.mgr.start()
      await dead.mgr.close()
      await left.exited
      assert.match(dead.warnings.join(), /left behind/)
      assert.ok(running(other.pid))
    } finally {
      await left.kill()
      await other.kill()
    }
  })

  it('runs one cloudflared for all previews, adds and removes routes, and stops it on close', async () => {
    const t = setup(STAY)
    process.env.TUNNEL_TOKEN = 'someone-elses'
    process.env.TUNNEL_LOGLEVEL = 'debug'
    try {
      await Promise.all([t.mgr.start(), t.mgr.start()])
    } finally {
      delete process.env.TUNNEL_TOKEN
      delete process.env.TUNNEL_LOGLEVEL
    }
    const urls: string[] = []
    const logged: string[] = []
    const sink = { write: (c: string) => void logged.push(c) }
    const app = createServer((_q, s) => s.end('app'))
    await new Promise<void>((r) => app.listen(0, '127.0.0.1', r))
    const port = (app.address() as AddressInfo).port
    try {
      const a = t.mgr.open({ port, host: 'a.example.com', logSink: sink, onUrl: (u) => urls.push(u) })
      const b = t.mgr.open({ port, host: 'b.example.com', logSink: sink, onUrl: (u) => urls.push(u) })
      assert.deepEqual(urls, ['https://a.example.com', 'https://b.example.com'])
      assert.match(logged.join(''), /\/logs\/preview-domain\/tunnel\.log/)
      await until(() => t.lines('env').length === 1)
      assert.deepEqual(t.lines('args'), [
        `tunnel --no-autoupdate --config ${join(t.dir, 'state', 'empty.yml')} run --credentials-file /secrets/tunnel.json --url http://127.0.0.1:${t.router.port()} ${ID}`,
      ])
      assert.deepEqual(t.lines('env'), ['token= level='])
      assert.equal(readFileSync(join(t.dir, 'state', 'empty.yml'), 'utf8'), '{}\n')
      assert.equal(await status(t.router.port(), 'a.example.com'), 200)
      await a.close()
      assert.equal(await status(t.router.port(), 'a.example.com'), 404)
      assert.equal(await status(t.router.port(), 'b.example.com'), 200)
      await b.close()
      assert.equal(t.lines('pids').length, 1, 'opening and closing previews never restarts it')
      assert.doesNotThrow(() => process.kill(Number(t.lines('pids')[0]), 0))
    } finally {
      await t.mgr.close()
      app.close()
    }
    assert.throws(() => process.kill(Number(t.lines('pids')[0]), 0))
  })

  it('restarts it when it exits, keeping the routes', async () => {
    const t = setup((dir) => `echo $$ >> "${dir}/pids"\n[ $(wc -l < "${dir}/pids") -lt 3 ] && exit 1\nexec sleep 30`)
    const exits: (number | null)[] = []
    try {
      const handle = t.mgr.open({ port: 1, host: 'a.example.com', logSink: { write() {} }, onUrl: () => {}, onExit: (c) => exits.push(c) })
      await until(() => t.lines('pids').length === 3)
      assert.deepEqual(exits, [1, 1])
      assert.equal(await status(t.router.port(), 'a.example.com'), 502, 'still routed (nothing listens on port 1)')
      await handle.close()
    } finally {
      await t.mgr.close()
    }
    assert.equal(t.lines('pids').length, 3)
  })

  it('closes cleanly while still starting, and needs a host name', async () => {
    const t = setup(STAY)
    assert.throws(() => t.mgr.open({ port: 1, logSink: { write() {} }, onUrl: () => {} }), /host name/)
    const starting = t.mgr.start()
    await t.mgr.close()
    await starting
    assert.deepEqual(t.lines('pids'), [])
  })
})
