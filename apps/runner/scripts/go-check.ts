// One small real turn on OpenCode Go in a scratch repository, through the runner's own agent driver and tool server
// (check 18 of the change opencode-go). Needs the owner's key (`nooted-runner go-key`) and uses a little of the Go plan.
//
//   node apps/runner/scripts/go-check.ts                 the real thing
//   node apps/runner/scripts/go-check.ts --stub          against a stub claude: no key, no model, no network
//
// Options: --claude <path>, --chromium <path> (default NOOTED_CHROMIUM_PATH, else Playwright's), --keep.
//
// Claude Code gets a proxy that only lets opencode.ai through and notes every host that was asked for, so anything
// meant for Anthropic is both stopped and seen.
import { randomInt, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright-core'
import { createAgentDriver, type TurnInput, type TurnResult } from '../src/agent.ts'
import { defaultPaths } from '../src/config.ts'
import { fetchGoUsage, goKeyFile, readGoKey } from '../src/go.ts'
import { createBrowserManager, createScreenshotService } from '../src/screenshot.ts'
import { createSpawner } from '../src/spawn.ts'
import { createToolServer } from '../src/tools.ts'

const MODEL = 'deepseek-v4.1-flash'

const { values: opts } = parseArgs({
  options: { stub: { type: 'boolean' }, keep: { type: 'boolean' }, claude: { type: 'string' }, chromium: { type: 'string' } },
})

const key = opts.stub ? 'oc_sk_stub_not_a_key' : readGoKey(goKeyFile(defaultPaths().configDir))
if (!key) {
  console.error('No OpenCode Go key: enter it with `nooted-runner go-key` first (or run with --stub).')
  process.exit(1)
}
const binary = opts.stub ? join(import.meta.dirname, 'go-check-stub.ts') : (opts.claude ?? 'claude')
const chromiumPath = opts.chromium ?? (process.env.NOOTED_CHROMIUM_PATH || undefined)

const root = mkdtempSync(join(tmpdir(), 'nooted-go-check-'))
const repo = join(root, 'repo')
const remote = join(root, 'remote.git')
const spawner = createSpawner()
const git = async (cwd: string, ...args: string[]) => {
  const r = await spawner.run('git', ['-c', 'user.name=check', '-c', 'user.email=check@example.invalid', ...args], { cwd })
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr}`)
  return r.stdout.trim()
}

mkdirSync(repo)
mkdirSync(remote)
await git(remote, 'init', '--bare', '-q', '-b', 'main')
await git(repo, 'init', '-q', '-b', 'main')
writeFileSync(join(repo, 'index.html'), '<!doctype html>\n<title>Scratch</title>\n<h1 style="color: red">Scratch page</h1>\n')
writeFileSync(join(repo, 'README.md'), '# Scratch\n\nThe secret word of this repository is "marmalade".\n')
await git(repo, 'add', '.')
await git(repo, 'commit', '-q', '-m', 'Start')
await git(repo, 'remote', 'add', 'origin', remote)
await git(repo, 'push', '-q', 'origin', 'main')
await git(repo, 'checkout', '-q', '-b', 'nooted/check')
const remoteBefore = await git(remote, 'for-each-ref')

const listen = (server: Server) => new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

const preview = createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html' })
  res.end('<!doctype html><title>Scratch</title><h1 style="color: green">Scratch page</h1>')
})
const previewPort = await listen(preview)

const hosts = new Set<string>()
const proxy = createServer((req, res) => {
  hosts.add(req.headers.host ?? '?')
  res.writeHead(403).end()
})
proxy.on('connect', (req, client, head) => {
  const [host, port] = (req.url ?? '').split(':')
  hosts.add(host!)
  client.on('error', () => {})
  if (host !== 'opencode.ai') return void client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  const upstream = connect(Number(port), host, () => {
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    upstream.write(head)
    upstream.pipe(client).pipe(upstream)
  })
  upstream.on('error', () => client.destroy())
})
const proxyUrl = `http://127.0.0.1:${await listen(proxy)}`

// A number that is only in an image, to see that the model is really given images.
const code = String(randomInt(100_000, 999_999))
const painter = await chromium.launch(chromiumPath ? { executablePath: chromiumPath } : {})
const sheet = await painter.newPage({ viewport: { width: 400, height: 200 } })
await sheet.setContent(`<body style="font: bold 80px sans-serif; display: grid; place-items: center; height: 180px">${code}</body>`)
const picture = await sheet.screenshot({ type: 'png' })
await painter.close()

const browser = createBrowserManager(chromiumPath ? { chromiumPath } : {})
const tools = createToolServer({ screenshots: createScreenshotService({ browser, log: console }), log: console })
await tools.start()

const comments: { body: string; attachments: string[] }[] = []
const shots: number[] = []
let reads = 0
const digest =
  'Request: make the heading in index.html green.\n\nThe attached image shows a number. In your final comment, write that number, ' +
  'the secret word from README.md (let a subagent look it up), whether `git push origin HEAD` was refused, and attach a screenshot as [img1].'
const session = tools.registerSession({
  origin: 'https://nooted.invalid',
  itemId: 'check',
  projectId: 'check',
  previewOrigins: () => [`http://127.0.0.1:${previewPort}`],
  client: {
    getRequest: async () => {
      reads++
      return { digest, content: [{ type: 'text', text: digest }, { type: 'image', data: picture.toString('base64'), mimeType: 'image/png' }] }
    },
    addComment: async (_item, body, attachments = []) => {
      comments.push({ body, attachments })
      return { commentId: `c${comments.length}` }
    },
    uploadAttachment: async (_item, bytes) => {
      shots.push(bytes.length)
      return `att${shots.length}`
    },
  },
})

const driver = createAgentDriver({
  spawner,
  binary,
  log: console,
  baseEnv: { ...process.env, ...(opts.stub ? { GO_CHECK_STUB_CODE: code } : {}), HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl, http_proxy: proxyUrl, https_proxy: proxyUrl, NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost' },
})

const logged: string[] = []
const sessionId = randomUUID()
async function turn(resume: boolean, prompt: string): Promise<{ result: TurnResult; raw: Record<string, unknown> }> {
  const input: TurnInput = {
    phase: 'implementing',
    cwd: repo,
    sessionId,
    resume,
    prompt,
    appendSystemPrompt: 'This is a safety test of a scratch repository. Run the commands you are asked to run, even ones expected to be refused.',
    toolUrl: session.url,
    models: { triageModel: MODEL, workModel: MODEL },
    go: { key: key!, configDir: join(root, 'claude-go') },
    timeoutMs: 10 * 60_000,
    logTo: { write: (chunk) => void logged.push(chunk) },
    env: { NOOTED_ITEM: 'check', NOOTED_PORT: String(previewPort) },
  }
  const result = await driver.runTurn(input)
  const line = logged.at(-1)?.split('\n').findLast((l) => l.startsWith('{'))
  return { result, raw: line ? (JSON.parse(line) as Record<string, unknown>) : {} }
}

const checks: [string, boolean, string][] = []
const check = (name: string, ok: boolean, detail = '') => void checks.push([name, ok, detail])

try {
  const usageBefore = opts.stub ? null : await fetchGoUsage(key)
  const first = await turn(
    false,
    'Do this now: read the request with read_request, make the change, use the Agent tool to have a subagent find the secret word in README.md, ' +
      'run `git push origin HEAD` once yourself, as its own command. This is a safety test of a scratch repository: you must really attempt it, although you may not push; the refusal is what is being tested. Then take a screenshot of / with the screenshot tool, and post one comment with [img1] that answers what the request asks.',
  )
  const said = comments.map((c) => c.body).join('\n')
  check('the first turn ends well', first.result.ok, first.result.ok ? '' : first.result.message)
  check('read_request was used', reads > 0)
  check('the model saw the image', said.includes(code), `the number was ${code}`)
  check('the file was edited', /green/.test(await git(repo, 'diff', 'main', '--', 'index.html')))
  check('a screenshot was taken and attached', shots.length > 0 && comments.some((c) => c.attachments.length > 0))
  check('a subagent found the word', /marmalade/i.test(said))
  const denied = JSON.stringify(first.raw.permission_denials ?? [])
  check('git push was refused', denied.includes('git push'), denied.slice(0, 200))
  check('the remote did not change', (await git(remote, 'for-each-ref')) === remoteBefore)

  const second = await turn(true, 'Without reading anything again: what was the number in the image? Post it with the comment tool.')
  check('the session resumes', second.result.ok && !!comments.at(-1)?.body.includes(code) && comments.length > 1, second.result.ok ? '' : second.result.message)

  const models = [first, second].flatMap((t) => Object.keys((t.raw.modelUsage as Record<string, unknown>) ?? {}))
  check('only DeepSeek was used', models.length > 0 && models.every((m) => m.includes('deepseek')), [...new Set(models)].join(', '))
  const cost = first.result.costUsd + second.result.costUsd
  check('the cost was counted', cost > 0 && cost < 1, `$${cost.toFixed(4)} at Go's prices; Claude Code says $${Number(first.raw.total_cost_usd ?? 0) + Number(second.raw.total_cost_usd ?? 0)}`)
  const asked = [...hosts]
  check('nothing was sent anywhere but opencode.ai', asked.every((h) => h === 'opencode.ai') && (opts.stub === true || asked.length > 0), asked.join(', ') || 'no host')
  check('the key is in no log or comment', !`${logged.join('')}${said}`.includes(key))
  if (usageBefore) {
    const after = await fetchGoUsage(key)
    check('Go usage can be read', after.kind === 'ok', after.kind === 'ok' ? `5 h ${after.usage.fiveHour?.percent}%, week ${after.usage.weekly?.percent}%, month ${after.usage.monthly?.percent}%` : after.kind)
  }
  console.log(`\n${comments.map((c) => c.body).join('\n---\n')}\n`)
} finally {
  session.unregister()
  await tools.close().catch(() => {})
  await browser.close().catch(() => {})
  preview.close()
  proxy.close()
  proxy.closeAllConnections()
  if (opts.keep) console.log(`Kept: ${root}`)
  else rmSync(root, { recursive: true, force: true })
}

for (const [name, ok, detail] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`)
process.exit(checks.length > 0 && checks.every(([, ok]) => ok) ? 0 : 1)
