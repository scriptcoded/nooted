import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { Logger } from './log.ts'
import { createSpawner } from './spawn.ts'
import { createTunnelManager } from './tunnel.ts'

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
