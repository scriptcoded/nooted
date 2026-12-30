// Shared helpers of the end-to-end walks (e2e.test.ts, e2e-multi.test.ts). Not a test.
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:net'

export function hasWt(): boolean {
  try {
    execFileSync('wt', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}
export const needWt = hasWt() ? false : 'wt is not on PATH (the real-wt end-to-end walks are skipped)'

export const sh = (cwd: string, cmd: string, ...args: string[]) => execFileSync(cmd, args, { cwd, encoding: 'utf8' }).trim()
export const git = (cwd: string, ...args: string[]) => sh(cwd, 'git', ...args)

const handedOut = new Set<number>()

/** Binds `port` on every interface (as dev servers do) and releases it; true when it was free. */
function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer()
    s.once('error', () => resolve(false))
    s.listen(port, () => s.close(() => resolve(true)))
  })
}

/**
 * A base port with `count` consecutive free ports (base .. base+count-1), as the runner's slot allocator uses them.
 * Ports come from 20000-29999, below the kernel's ephemeral range (32768+), where outgoing connections take their
 * local ports and a port the OS just reported free can be gone before the test binds it. Every port in the block is
 * probed, and a port already handed out in this process is never returned twice.
 */
export async function freePortRange(count = 1): Promise<number> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const base = 20_000 + Math.floor(Math.random() * (10_000 - count))
    const block = Array.from({ length: count }, (_, i) => base + i)
    if (block.some((p) => handedOut.has(p))) continue
    let ok = true
    for (const p of block) if (!(await canBind(p))) ok = false
    if (!ok) continue
    for (const p of block) handedOut.add(p)
    return base
  }
  throw new Error(`could not find ${count} free consecutive ports in 20000-29999`)
}

export const freePort = (): Promise<number> => freePortRange(1)

export async function until(what: string, cond: () => boolean | Promise<boolean>, ms = 90_000): Promise<void> {
  const end = Date.now() + ms
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`)
    await new Promise((r) => setTimeout(r, 25))
  }
}

export async function answers(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) })
    return true
  } catch {
    return false
  }
}

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// --- the scripted `claude` ------------------------------------------------------------------------

export const CLAUDE_STUB = `#!/usr/bin/env node
const fs = require('fs')
const path = require('path')
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'))
const argv = process.argv.slice(2)
const arg = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1] }
const note = (file, line) => fs.appendFileSync(path.join(cfg.markers, file), line + '\\n')
const fail = (m) => note('failures.txt', m)
const env = process.env
if (env.SSH_AUTH_SOCK !== undefined) fail('SSH_AUTH_SOCK leaked into the agent')
if (env.GH_TOKEN !== undefined) fail('GH_TOKEN leaked into the agent')
if (env.GIT_CONFIG_KEY_0 !== 'credential.helper' || env.GIT_CONFIG_VALUE_0 !== '') fail('credential helper was not emptied')
const tools = (arg('--tools') || '').split(',')
const implementing = tools.includes('Edit')
const resumed = argv.includes('--resume')
const phase = implementing ? 'implementing' : resumed ? 'discussion' : 'triage'
note('turns.jsonl', JSON.stringify({ phase, cwd: process.cwd(), env: { port: env.NOOTED_PORT, slot: env.NOOTED_SLOT, item: env.NOOTED_ITEM, mark: env.E2E_MARK } }))

async function main() {
  const { Client } = await import(cfg.clientUrl)
  const { StreamableHTTPClientTransport } = await import(cfg.httpUrl)
  const url = JSON.parse(arg('--mcp-config')).mcpServers.nooted.url
  const client = new Client({ name: 'stub-claude', version: '0' })
  await client.connect(new StreamableHTTPClientTransport(new URL(url)))
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args || {} })
    if (r.isError) fail(name + ' failed: ' + JSON.stringify(r.content))
    return r.content.filter((b) => b.type === 'text').map((b) => b.text).join('\\n')
  }
  const digest = await call('read_request')
  if (cfg.sleepMs) await new Promise((r) => setTimeout(r, cfg.sleepMs))
  if (!implementing) {
    if (!resumed) await call('comment', { reply: 'Understood, I plan to change the heading. Say go.' })
    else {
      const humans = digest.split('\\n').filter((l) => l.startsWith('- [user] '))
      await call('comment', { reply: 'Replying to: ' + (humans.at(-1) || '').slice(9) })
    }
  } else {
    for (const k of ['port', 'slot', 'item', 'mark']) if (!env['NOOTED_' + k.toUpperCase()] && k !== 'mark') fail('missing NOOTED_' + k)
    if (!env.E2E_MARK) fail('manifest env E2E_MARK missing')
    try {
      const res = await fetch('http://127.0.0.1:' + env.NOOTED_PORT + '/')
      if (!(await res.text()).includes('<h1>')) fail('dev server answered without the page')
    } catch (e) { fail('dev server not reachable on NOOTED_PORT: ' + e.message) }
    const file = path.join(process.cwd(), 'index.html')
    const text = fs.readFileSync(file, 'utf8')
    // 'clash': each request writes its own heading, so two of them conflict; an open merge is resolved to both.
    const heading = cfg.mode === 'clash' ? 'New heading of ' + env.NOOTED_ITEM : 'New heading'
    fs.writeFileSync(file, text.includes('<<<<<<<') ? '<html><body><h1>New heading of both</h1></body></html>\\n' : text.replace('Old heading', heading))
    if (cfg.mode === 'workflow') {
      fs.mkdirSync(path.join(process.cwd(), '.github', 'workflows'), { recursive: true })
      fs.writeFileSync(path.join(process.cwd(), '.github', 'workflows', 'ci.yml'), 'name: ci\\n')
    }
    let attachmentIds
    if (cfg.screenshot) {
      const t = await call('screenshot', { target: '/' })
      const m = /attachment (\\S+?)\\./.exec(t)
      if (m) attachmentIds = [m[1]]
      else fail('screenshot gave no attachment: ' + t)
    }
    await call('comment', { reply: 'Changed the heading to New heading. See [img1].', ...(attachmentIds ? { attachmentIds } : {}) })
  }
  await client.close()
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: arg('--session-id') || arg('--resume'), total_cost_usd: Number(cfg.costUsd ?? 0.05), num_turns: 3 }))
}
main().catch((e) => { fail('stub crashed: ' + e.stack); process.exit(1) })
`
