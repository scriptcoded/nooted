import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { loadConfig } from './config.ts'
import { authFileFor } from './auth.ts'
import { createStateStore } from './state.ts'
import { adoptInbox, createBasics, createRuntime, enqueueAdoption, resolveDirs } from './runtime.ts'
import { originSlug } from './origin.ts'

describe('runtime', () => {
  it('wires everything from a config, starts nothing network-facing beyond the loopback tool server, and closes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'))
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    const configFile = join(dir, 'config.json')
    writeFileSync(configFile, JSON.stringify({ url: 'https://nooted.test', projects: [{ id: 'p1', repo }], stateDir: join(dir, 'state') }))
    const config = loadConfig(configFile)
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'cfg') }
    const runtime = await createRuntime(config, { dryRun: true, env, claude: '/nonexistent/claude' })
    assert.deepEqual(runtime.orchestrator.status(), [])
    runtime.abortAgents()
    await runtime.close()
    assert.equal(resolveDirs(config, env).stateFile, join(dir, 'state', 'state.json'))
    assert.equal(resolveDirs(config, env).logDir, join(dir, 'state', 'logs'))
  })

  it('persists an origin that needs login in the state file, and drops a stale record at start-up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'))
    const repo = join(dir, 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: repo })
    execFileSync('git', ['remote', 'add', 'origin', 'https://example.test/r.git'], { cwd: repo })
    const configFile = join(dir, 'config.json')
    writeFileSync(configFile, JSON.stringify({ url: 'https://nooted.test', projects: [{ id: 'p1', repo }], stateDir: join(dir, 'state'), pollIntervalMs: 50 }))
    const config = loadConfig(configFile)
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'cfg') }
    const stateFile = resolveDirs(config, env).stateFile
    // A record left by an earlier process about another origin.
    const seed = createStateStore(stateFile)
    seed.load()
    seed.setOriginSignIn('https://old.test', { needsLogin: true, since: 1 })
    seed.save()
    const runtime = await createRuntime(config, { dryRun: true, env, claude: '/nonexistent/claude' })
    assert.equal(createStateStore(stateFile).load().origins, undefined)
    // No token file: the first poll fails with NeedsLoginError, which marks the origin.
    const abort = new AbortController()
    const running = runtime.orchestrator.run(abort.signal).catch(() => {})
    for (let i = 0; i < 100 && !createStateStore(stateFile).load().origins; i++) await new Promise((r) => setTimeout(r, 50))
    abort.abort()
    await running
    runtime.abortAgents()
    await runtime.close()
    const origins = createStateStore(stateFile).load().origins
    assert.equal(origins?.['https://nooted.test']?.needsLogin, true)
    assert.equal(typeof origins?.['https://nooted.test']?.since, 'number')
  })

  it('enqueueAdoption writes into the adopt inbox', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'))
    const file = enqueueAdoption(dir, { itemId: 'abc', projectId: 'p1' })
    assert.equal(file, join(adoptInbox(dir), 'abc.json'))
    assert.ok(existsSync(file))
  })

  function twoOriginSetup() {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'))
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    const configFile = join(dir, 'config.json')
    writeFileSync(configFile, JSON.stringify({ repos: [repo], origins: ['https://a.test', 'https://b.test'], stateDir: join(dir, 'state') }))
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'cfg') }
    return { dir, configFile, env, config: loadConfig(configFile) }
  }

  it('redacts the tokens of every origin auth file, including ones that change or appear later', () => {
    const s = twoOriginSetup()
    const dirs = resolveDirs(s.config, s.env)
    const write = (origin: string, access: string, refresh: string) => {
      const f = authFileFor(dirs.authDir, origin)
      mkdirSync(join(f, '..'), { recursive: true })
      writeFileSync(f, JSON.stringify({ origin, tokens: { access_token: access, refresh_token: refresh, token_type: 'Bearer' } }))
    }
    write('https://a.test', 'access-token-A', 'refresh-token-A')
    const b = createBasics(s.config, { env: s.env })
    const log = (name: string) => readFileSync(join(dirs.logDir, originSlug('https://a.test'), 'i1', `${name}.log`), 'utf8')
    b.logger.forRequest('i1', 'x', 'https://a.test').write('one access-token-A two\n')
    assert.equal(log('x'), 'one [redacted] two\n')
    // The second origin signs in while the runner is running; the first rotates.
    write('https://b.test', 'access-token-B', 'refresh-token-B')
    write('https://a.test', 'access-token-A2', 'refresh-token-A2')
    const sink = b.logger.forRequest('i1', 'y', 'https://a.test')
    sink.write('b=access-token-B r=refresh-token-B a2=access-token-A2 ra=refresh-token-A2\n')
    assert.equal(log('y'), 'b=[redacted] r=[redacted] a2=[redacted] ra=[redacted]\n')
  })

  it('adopts a legacy auth.json for the old config url at startup', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'))
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    const configFile = join(dir, 'config.json')
    writeFileSync(configFile, JSON.stringify({ url: 'https://nooted.test', projects: [{ id: 'p1', repo }], stateDir: join(dir, 'state') }))
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'cfg') }
    const config = loadConfig(configFile)
    const dirs = resolveDirs(config, env)
    mkdirSync(join(dirs.authFile, '..'), { recursive: true })
    writeFileSync(dirs.authFile, JSON.stringify({ tokens: { access_token: 'x', token_type: 'Bearer' } }))
    const runtime = await createRuntime(config, { dryRun: true, env, claude: '/nonexistent/claude' })
    assert.equal(existsSync(dirs.authFile), false)
    assert.equal(existsSync(authFileFor(dirs.authDir, 'https://nooted.test')), true)
    runtime.abortAgents()
    await runtime.close()
  })

  it('refuses a version 1 state file when the config no longer names one origin', async () => {
    const s = twoOriginSetup()
    const dirs = resolveDirs(s.config, s.env)
    mkdirSync(dirs.stateDir, { recursive: true })
    writeFileSync(dirs.stateFile, JSON.stringify({ version: 1, projects: {}, requests: {} }))
    await assert.rejects(createRuntime(s.config, { dryRun: true, env: s.env }), /cannot be migrated/)
  })

  it('enqueueAdoption keeps the same item id on two origins apart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'))
    const a = enqueueAdoption(dir, { itemId: 'abc', projectId: 'p1', origin: 'https://a.test' })
    const b = enqueueAdoption(dir, { itemId: 'abc', projectId: 'p1', origin: 'https://b.test' })
    assert.notEqual(a, b)
  })

  it('clones repos listed by address into the state folder, on request only', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'))
    const remote = join(dir, 'shop.git')
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
    const address = `file://${remote}`
    const configFile = join(dir, 'config.json')
    writeFileSync(configFile, JSON.stringify({ repos: [address], stateDir: join(dir, 'state') }))
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'cfg') }
    const config = loadConfig(configFile)
    const runtime = await createRuntime(config, { dryRun: true, env, claude: '/nonexistent/claude' })
    assert.equal(existsSync(join(dir, 'state', 'repos')), false)
    const said: string[] = []
    await runtime.cloneRepos((l) => said.push(l), new AbortController().signal)
    assert.deepEqual(said, [`Cloning ${address}…`])
    assert.equal(readdirSync(join(dir, 'state', 'repos')).length, 1)
    await runtime.close()
  })
})

describe('runtime with a preview domain', () => {
  it('starts the shared tunnel and checks the domain only in run(), and stops the tunnel on close', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rt-'))
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    const credentialsFile = join(dir, 'tunnel.json')
    writeFileSync(credentialsFile, JSON.stringify({ TunnelID: '0b5c6f2a-1d3e-4a7b-9c8d-2e4f6a8b0c1d', TunnelSecret: 'c2VjcmV0' }))
    const argsFile = join(dir, 'args')
    const cloudflared = join(dir, 'cloudflared')
    writeFileSync(cloudflared, `#!/bin/sh\necho "$$ $*" >> "${argsFile}"\necho "stub tunnel up"\nexec sleep 30\n`)
    chmodSync(cloudflared, 0o755)
    const configFile = join(dir, 'config.json')
    writeFileSync(
      configFile,
      JSON.stringify({
        url: 'https://nooted.test',
        projects: [{ id: 'p1', repo }],
        stateDir: join(dir, 'state'),
        pollIntervalMs: 50,
        previewDomain: { domain: 'example.com', credentialsFile },
      }),
    )
    const env = { ...process.env, XDG_CONFIG_HOME: join(dir, 'cfg') }
    const lines: string[] = []
    // Stands in for the public side: what the tunnel would hand to the router.
    const publicSide = (async (url: string) => {
      const port = /--url http:\/\/127\.0\.0\.1:(\d+)/.exec(existsSync(argsFile) ? readFileSync(argsFile, 'utf8') : '')?.[1]
      if (!port) return new Response('error code: 1033', { status: 530 })
      return new Promise<Response>((resolve, reject) => {
        request({ host: '127.0.0.1', port, headers: { host: new URL(url).host }, agent: false }, (res) => {
          res.resume()
          resolve(new Response(null, { status: res.statusCode!, headers: res.headers as Record<string, string> }))
        })
          .on('error', reject)
          .end()
      })
    }) as typeof fetch
    const runtime = await createRuntime(loadConfig(configFile), { dryRun: true, env, claude: '/nonexistent/claude', cloudflared, fetch: publicSide, echo: (l) => lines.push(l) })
    assert.equal(existsSync(argsFile), false, 'nothing starts before run()')
    const abort = new AbortController()
    const running = runtime.orchestrator.run(abort.signal)
    for (let i = 0; i < 600 && !lines.some((l) => l.includes('reaches this runner')); i++) await new Promise((r) => setTimeout(r, 25))
    abort.abort()
    await running
    await runtime.orchestrator.shutdown()
    await runtime.close()
    assert.ok(lines.some((l) => l.includes('Preview domain example.com reaches this runner')), lines.join(''))
    const pid = Number(readFileSync(argsFile, 'utf8').split(' ')[0])
    assert.throws(() => process.kill(pid, 0), 'cloudflared is gone')
    const log = readFileSync(join(dir, 'state', 'logs', 'preview-domain', 'tunnel.log'), 'utf8')
    assert.match(log, /stub tunnel up/)
    assert.doesNotMatch(lines.join('') + log, /c2VjcmV0/)
  })
})
