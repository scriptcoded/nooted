#!/usr/bin/env node
import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { basename, delimiter, join } from 'node:path'
import * as gitOps from './git.ts'
import { adoptLegacyAuth, authFileFor, login as defaultLogin, NeedsLoginError } from './auth.ts'
import { createRepoLock, isGitAddress, parseGitAddress, repoName } from './clones.ts'
import { defaultPaths, legacyOriginOf, loadConfig, trustedOrigins } from './config.ts'
import type { Config } from './config.ts'
import { checkDomain, defaultDoctorDeps, runDoctor } from './doctor.ts'
import type { DoctorDeps } from './doctor.ts'
import { fetchGoUsage, goKeyFile, removeGoKey, writeGoKey } from './go.ts'
import { runInit } from './init.ts'
import { NoUsableOriginError } from './orchestrator.ts'
import { normalizeOrigin, sameOrigin } from './origin.ts'
import { readTunnelId } from './preview-domain.ts'
import { createProjectRegistry } from './projects.ts'
import { createBasics, createClones, createRuntime, enqueueAdoption, resolveDirs } from './runtime.ts'
import type { Runtime, RuntimeOptions } from './runtime.ts'
import { createSpawner } from './spawn.ts'
import { createStateStore, requestKey } from './state.ts'

export const USAGE = `Usage: nooted-runner <command> [options]

Commands:
  login [origin-or-project]     Sign in to a Nooted origin (prints a URL to open; stores tokens owner-only)
  go-key [remove]               Enter (or remove) the OpenCode Go key of projects set to Go; asked for, never an argument
  run [--dry-run]               Poll Nooted and work on change requests until stopped
  status                        Show tracked requests from the state file (no running process needed)
  doctor [item-id]              Check why a request's preview shows nothing: runner, worktree, dev server, tunnel, logs
                                (item id may be a unique prefix; optional when exactly one request is tracked)
  adopt <item-id> [--project <id>] [--origin <url>]
                                Start tracking an older request; picked up by the running (or next) \`run\`
  init <project> [--origin <url>]
                                Prepare a repository: write .nooted/preview.yml, NOOTED.md and .nooted/runner.yml, then validate a preview

Options:
  --config <path>               Config file (default: ${'$'}XDG_CONFIG_HOME/nooted-runner/config.json)
  --origin <url>                (adopt, init) Pick the Nooted origin when a project id exists on several
  --dry-run                     (run) Do every release step except merge and push
  -h, --help                    Show this help

Exit codes: 0 ok, 1 error, 2 usage.
`

export const REQUIRED_BINARIES: Array<{ name: string; hint: string }> = [
  { name: 'claude', hint: 'install Claude Code: https://docs.claude.com/en/docs/claude-code' },
  { name: 'git', hint: 'install git from your package manager' },
  { name: 'wt', hint: 'install worktrunk: https://worktrunk.dev (e.g. `brew install worktrunk`)' },
  { name: 'cloudflared', hint: 'install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/' },
]

/** True when `name` resolves to an executable file on PATH. */
export function binaryOnPath(name: string, env: NodeJS.ProcessEnv = process.env): boolean {
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue
    try {
      accessSync(join(dir, name), constants.X_OK)
      return true
    } catch {
      // keep looking
    }
  }
  return false
}

/** Missing required binaries as printable lines (empty when all are present). */
export function preflight(has: (name: string) => boolean, binaries = REQUIRED_BINARIES): string[] {
  return binaries.filter((b) => !has(b.name)).map((b) => `Missing required program \`${b.name}\`: ${b.hint}`)
}

export type CliDeps = {
  stdout(text: string): void
  stderr(text: string): void
  env: NodeJS.ProcessEnv
  hasBinary(name: string): boolean
  createRuntime(
    config: Config,
    opts: RuntimeOptions,
  ): Promise<Pick<Runtime, 'orchestrator' | 'abortAgents' | 'close'> & Partial<Pick<Runtime, 'cloneRepos'>>>
  login: typeof defaultLogin
  /** Reads one pasted line for `login` (the redirect URL fallback). Default: a line from stdin. */
  readRedirect?: (signal: AbortSignal) => Promise<string>
  /** Reads the Go key for `go-key` without showing it. Default: the terminal, or a line piped to stdin. */
  readSecret?: () => Promise<string>
  /** The fetch that `go-key` tries the key with. */
  fetch?: typeof fetch
  /**
   * Every project the runner can resolve right now (global entries and repo-local settings, under the trust rules).
   * Default: the project registry over the configured repos.
   */
  listProjects?(config: Config): Promise<CliProject[]>
  /**
   * Resolves a project id or name to its Nooted origin (undefined when unknown). Default: through listProjects.
   * Throws when the key matches projects on several origins.
   */
  originForProject?(config: Config, idOrName: string): string | undefined | Promise<string | undefined>
  runInit: typeof runInit
  /** Probes for `doctor` (fetch, runner process, files); default: real ones. Tests inject fakes. */
  doctor?: DoctorDeps
  /** Registers a handler for SIGINT/SIGTERM and returns an unregister function. */
  onSignal(handler: () => void): () => void
}

/** Reads one line from stdin; aborts (and releases stdin) when `signal` fires. */
async function readRedirectFromStdin(signal: AbortSignal): Promise<string> {
  const rl = createInterface({ input: process.stdin })
  try {
    return await rl.question('> ', { signal })
  } finally {
    rl.close()
  }
}

/** One line from the terminal without echo, or from a pipe. */
async function readSecretFromStdin(): Promise<string> {
  const input = process.stdin
  if (!input.isTTY) {
    let text = ''
    for await (const chunk of input) {
      text += String(chunk)
      if (text.includes('\n')) break
    }
    return text.split('\n')[0]!
  }
  input.setRawMode(true)
  input.setEncoding('utf8')
  try {
    return await new Promise<string>((resolve, reject) => {
      let text = ''
      input.on('data', (chunk: string) => {
        for (const c of chunk) {
          if (c === '\r' || c === '\n' || c === '\u0004') return resolve(text)
          if (c === '\u0003') return reject(new Error('Cancelled; nothing changed.'))
          if (c === '\u007f' || c === '\b') text = text.slice(0, -1)
          else if (c >= ' ') text += c
        }
      })
      input.resume()
    })
  } finally {
    input.setRawMode(false)
    input.pause()
    process.stdout.write('\n')
  }
}

/** A resolved project as the CLI needs it. */
export type CliProject = { origin: string; projectId: string; name?: string; repo: string; model?: string }

/** For reading only: nothing outside `run` clones. */
function readOnlyClones(config: Config, env: NodeJS.ProcessEnv) {
  return createClones(config, { spawner: createSpawner(), lock: createRepoLock(), log: { info() {}, warn() {} }, env })
}

/** One line per repo listed by address that has no clone, so its projects are not known. */
function notCloned(config: Config, env: NodeJS.ProcessEnv): string {
  const clones = readOnlyClones(config, env)
  return clones
    .entries()
    .filter((e) => clones.problem(e.path) !== null)
    .map((e) => `${e.address}: not cloned yet (\`nooted-runner run\` clones it)\n`)
    .join('')
}

async function defaultListProjects(config: Config, env: NodeJS.ProcessEnv): Promise<CliProject[]> {
  const registry = createProjectRegistry({ config, spawner: createSpawner(), clones: readOnlyClones(config, env), log: { write: () => {} } })
  const { projects } = await registry.resolveAll()
  return projects.map((p) => ({ origin: p.origin, projectId: p.projectId, ...(p.name ? { name: p.name } : {}), repo: p.repo, ...(p.model ? { model: p.model } : {}) }))
}

export function defaultDeps(): CliDeps {
  return {
    stdout: (t) => void process.stdout.write(t),
    stderr: (t) => void process.stderr.write(t),
    env: process.env,
    hasBinary: (n) => binaryOnPath(n),
    createRuntime,
    login: defaultLogin,
    runInit,
    onSignal(handler) {
      process.on('SIGINT', handler)
      process.on('SIGTERM', handler)
      return () => {
        process.off('SIGINT', handler)
        process.off('SIGTERM', handler)
      }
    },
  }
}

type Parsed = { command: string; positionals: string[]; config?: string; dryRun: boolean; project?: string; origin?: string; help: boolean }

class UsageError extends Error {}

function parseArgs(argv: string[]): Parsed {
  const out: Parsed = { command: '', positionals: [], dryRun: false, help: false }
  const rest: string[] = []
  // `pnpm --filter @nooted/runner start -- <command>` hands a literal leading `--` to the script.
  const args = argv[0] === '--' ? argv.slice(1) : argv
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    const value = (flag: string): string => {
      const v = args[++i]
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${flag} needs a value`)
      return v
    }
    if (a === '--help' || a === '-h') out.help = true
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--config') out.config = value(a)
    else if (a.startsWith('--config=')) out.config = a.slice('--config='.length)
    else if (a === '--project') out.project = value(a)
    else if (a.startsWith('--project=')) out.project = a.slice('--project='.length)
    else if (a === '--origin') out.origin = value(a)
    else if (a.startsWith('--origin=')) out.origin = a.slice('--origin='.length)
    else if (a.startsWith('-')) throw new UsageError(`Unknown option: ${a}`)
    else rest.push(a)
  }
  out.command = rest[0] ?? ''
  out.positionals = rest.slice(1)
  return out
}

/** The normalized form of an address; undefined for one that does not parse. */
function parseKey(address: string): string | undefined {
  try {
    return parseGitAddress(address).key
  } catch {
    return undefined
  }
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const pad = (s: string, n: number) => s.padEnd(n)

function table(rows: string[][]): string {
  const widths = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)))
  return rows.map((r) => r.map((cell, c) => (c === r.length - 1 ? cell : pad(cell, widths[c]!))).join('  ')).join('\n') + '\n'
}

/** Projects matching an id or a name; an id match wins over name matches. */
function matchProjects(all: CliProject[], key: string): CliProject[] {
  const byId = all.filter((p) => p.projectId === key)
  return byId.length ? byId : all.filter((p) => p.name === key)
}

/** Normalizes --origin and requires it to be trusted; throws UsageError otherwise. */
function originOption(raw: string | undefined, trusted: string[]): string | undefined {
  if (raw === undefined) return undefined
  let n: string
  try {
    n = normalizeOrigin(raw)
  } catch (e) {
    throw new UsageError(`Invalid --origin: ${errMsg(e)}`)
  }
  if (!trusted.includes(n)) throw new UsageError(`--origin ${n} is not a trusted origin: list it in \`origins\` in the runner config.`)
  return n
}

function ambiguous(key: string, found: CliProject[], hint = 'pass --origin <url>'): Error {
  return new Error(`Project ${key} exists on several origins (${[...new Set(found.map((p) => p.origin))].join(', ')}); ${hint}.`)
}

/**
 * Compact console form of a runner log line (`<iso> LEVEL message`): `HH:MM:SS message`, WARN/ERROR keep their level.
 * Continuation lines of a multi-line message are indented. Lines that do not parse pass through.
 */
export function compactEcho(line: string): string {
  const m = /^(\S+) (INFO|WARN|ERROR) ([\s\S]*?)\n?$/.exec(line)
  const d = m ? new Date(m[1]!) : null
  if (!m || !d || Number.isNaN(d.getTime())) return line.endsWith('\n') ? line : `${line}\n`
  const t = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
  const [first, ...rest] = m[3]!.split('\n')
  return [`${t} ${m[2] === 'INFO' ? '' : `${m[2]} `}${first}`, ...rest.map((l) => `         ${l}`)].join('\n') + '\n'
}

/** Runs the CLI; resolves to the process exit code. */
export async function main(argv: string[], deps: CliDeps = defaultDeps()): Promise<number> {
  let args: Parsed
  try {
    args = parseArgs(argv)
  } catch (e) {
    deps.stderr(`${errMsg(e)}\n\n${USAGE}`)
    return 2
  }
  if (args.help) {
    deps.stdout(USAGE)
    return 0
  }
  if (!args.command) {
    deps.stderr(USAGE)
    return 2
  }
  const usage = (msg: string) => {
    deps.stderr(`${msg}\n\n${USAGE}`)
    return 2
  }
  const configPath = args.config ?? defaultPaths(deps.env).configFile
  const needNoArgs = (): boolean => args.positionals.length === 0
  const listProjects = (config: Config) => (deps.listProjects ? deps.listProjects(config) : defaultListProjects(config, deps.env))

  try {
    switch (args.command) {
      case 'login': {
        if (args.positionals.length > 1) return usage('login takes at most one argument: an origin URL or a project')
        const config = loadConfig(configPath)
        const trusted = trustedOrigins(config)
        const paths = defaultPaths(deps.env)
        const authDir = paths.authDir
        const target = args.positionals[0]
        let origin: string
        if (target && /^https?:\/\//i.test(target)) {
          try {
            origin = normalizeOrigin(target)
          } catch (e) {
            return usage(errMsg(e))
          }
        } else if (target) {
          const found = await (deps.originForProject
            ? deps.originForProject(config, target)
            : (async () => {
                const m = matchProjects(await listProjects(config), target)
                if (new Set(m.map((p) => p.origin)).size > 1) throw ambiguous(target, m, 'pass the origin URL')
                return m[0]?.origin
              })())
          if (!found) {
            deps.stderr(`Unknown project ${target}: pass an origin URL or a known project id or name.\n${notCloned(config, deps.env)}`)
            return 1
          }
          origin = normalizeOrigin(found)
        } else if (trusted.length === 1) {
          origin = trusted[0]!
        } else {
          deps.stderr(
            trusted.length === 0
              ? 'No trusted Nooted origins are configured: pass an origin URL (and list it in `origins` in the runner config).\n'
              : `Several Nooted origins are trusted; say which to sign in to:\n${trusted.map((o) => `  nooted-runner login ${o}`).join('\n')}\n`,
          )
          return 2
        }
        adoptLegacyAuth({
          legacyFile: paths.authFile,
          authDir,
          legacyOrigin: config.url ? normalizeOrigin(config.url) : undefined,
          trustedOrigins: trusted,
          log: (m) => deps.stdout(`${m}\n`),
        })
        await deps.login({
          url: origin,
          authFile: authFileFor(authDir, origin),
          log: (m) => deps.stdout(`${m}\n`),
          readRedirect: deps.readRedirect ?? readRedirectFromStdin,
        })
        if (trusted.includes(origin)) deps.stdout('Signed in to Nooted. You can now run `nooted-runner run`.\n')
        else deps.stdout(`Signed in, but ${origin} is not listed in \`origins\` in the runner config, so no project will use it until you add it.\n`)
        return 0
      }

      case 'go-key': {
        // Never taken as an argument, which the shell would remember; and never said back.
        if (args.positionals.length > 1 || (args.positionals.length === 1 && args.positionals[0] !== 'remove')) {
          return usage('go-key takes only `remove`; the key itself is asked for')
        }
        const file = goKeyFile(defaultPaths(deps.env).configDir)
        if (args.positionals[0] === 'remove') {
          deps.stdout(removeGoKey(file) ? 'The OpenCode Go key is removed. Projects set to Go use Claude now.\n' : 'There was no OpenCode Go key.\n')
          return 0
        }
        deps.stdout('Paste the OpenCode Go API key (it is not shown), then press Enter.\n')
        const key = (await (deps.readSecret ?? readSecretFromStdin)()).trim()
        if (!key || /\s/.test(key)) {
          deps.stderr('No key was entered; nothing changed.\n')
          return 1
        }
        const read = await fetchGoUsage(key, deps.fetch ? { fetch: deps.fetch } : {})
        if (read.kind === 'rejected') {
          deps.stderr(
            read.status === 403
              ? 'OpenCode says this key has no Go subscription (HTTP 403). Nothing was saved.\n'
              : 'OpenCode does not take this key (HTTP 401). Nothing was saved.\n',
          )
          return 1
        }
        writeGoKey(file, key)
        if (read.kind === 'ok') {
          const used = [['5 hours', read.usage.fiveHour], ['week', read.usage.weekly], ['month', read.usage.monthly]] as const
          deps.stdout(`OpenCode takes the key. Used: ${used.flatMap(([name, w]) => (w ? [`${name} ${w.percent}%`] : [])).join(', ')}.\n`)
        } else {
          deps.stdout(`The key could not be tried (${read.problem}); it is saved anyway.\n`)
        }
        deps.stdout(
          `Saved to ${file}, readable by you only. A running runner uses it from its next step.\n` +
            'DeepSeek also needs "Global" allowed under Regions in the OpenCode workspace\'s privacy settings.\n',
        )
        return 0
      }

      case 'run': {
        if (!needNoArgs()) return usage('run takes no arguments')
        const config = loadConfig(configPath)
        const missing = preflight(deps.hasBinary)
        if (missing.length) {
          deps.stderr(missing.join('\n') + '\n')
          return 1
        }
        const runtime = await deps.createRuntime(config, {
          dryRun: args.dryRun,
          configPath,
          env: deps.env,
          echo: (line) => deps.stdout(compactEcho(line)),
        })
        const abort = new AbortController()
        let signalled = false
        const off = deps.onSignal(() => {
          if (signalled) return
          signalled = true
          deps.stderr('Stopping: finishing up (state is kept; a restart recovers it)...\n')
          abort.abort()
        })
        let code = 0
        try {
          // Clones first, so the banner counts their projects. A failed clone is reported and retried while running.
          await runtime.cloneRepos?.((line) => deps.stdout(`${line}\n`), abort.signal)
          if (!abort.signal.aborted) {
            let resolved: CliProject[] | null = null
            try {
              resolved = await listProjects(config)
            } catch {
              // The banner is informational; the runner reports resolution problems itself.
            }
            const dirs = resolveDirs(config, deps.env)
            const origins = new Set(resolved?.map((p) => p.origin))
            const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
            deps.stdout(
              `nooted-runner ${args.dryRun ? '(dry run) ' : ''}started: ${resolved ? `${plural(resolved.length, 'project')} on ${plural(origins.size, 'origin')}` : 'projects not resolved yet'}, polling every ${config.pollIntervalMs / 1000}s.\n` +
                `  Logs: ${dirs.logDir} (runner.log; per-request agent/preview logs in subfolders)\n` +
                `  Events are echoed below. Ctrl-C to stop.\n`,
            )
            await runtime.orchestrator.run(abort.signal)
          }
        } catch (e) {
          code = 1
          deps.stderr(e instanceof NeedsLoginError ? 'Run `nooted-runner login`\n' : e instanceof NoUsableOriginError ? `${e.message}\n` : `${errMsg(e)}\n`)
        } finally {
          off()
          // shutdown() sets its stopping flag first, so the turns killed next are not treated as failures.
          const stopped = runtime.orchestrator.shutdown()
          runtime.abortAgents()
          await stopped
          await runtime.orchestrator.idle()
          await runtime.close()
        }
        return code
      }

      case 'status': {
        if (!needNoArgs()) return usage('status takes no arguments')
        let config: Config | null = null
        try {
          config = loadConfig(configPath)
        } catch (e) {
          if (args.config) throw e
        }
        const stateFile = config ? resolveDirs(config, deps.env).stateFile : defaultPaths(deps.env).stateFile
        const store = createStateStore(stateFile, Date.now, { ...(config && legacyOriginOf(config) ? { legacyOrigin: legacyOriginOf(config)! } : {}) })
        store.load()
        const requests = store.list()
        if (requests.length === 0) {
          deps.stdout(`No tracked requests (${stateFile}).\n`)
          return 0
        }
        const rows = [['ITEM', 'ORIGIN', 'PROJECT', 'PHASE', 'BRANCH', 'PREVIEW', 'NOTE']]
        for (const r of requests) {
          const p = config?.projects.find((x) => x.id === r.projectId)
          const note = (r.attentionReason ?? r.lastError ?? '').replace(/\s+/g, ' ')
          rows.push([
            r.itemId,
            r.origin,
            p?.name ?? r.projectId,
            r.phase,
            r.branch ?? '-',
            r.previewUrl ?? '-',
            note.length > 80 ? `${note.slice(0, 79)}…` : note || '-',
          ])
        }
        deps.stdout(table(rows))
        // Whether each tracked origin has a token file (the file's presence only; tokens are not validated here).
        const authDir = defaultPaths(deps.env).authDir
        const origins = [...new Set(requests.map((r) => r.origin))]
        const known = store.state.origins ?? {}
        const describe = (o: string): string => {
          const file = authFileFor(authDir, o)
          if (!existsSync(file)) return 'not signed in'
          const n = known[o]
          // A login after the runner noticed the problem (newer token file) supersedes the recorded state.
          if (n?.needsLogin && statSync(file).mtimeMs <= n.since) {
            return `needs login${n.detail ? ` (${n.detail.replace(/\s+/g, ' ')})` : ''} — run: nooted-runner login ${o}`
          }
          return 'signed in'
        }
        deps.stdout(`origins: ${origins.map((o) => `${o} ${describe(o)}`).join('; ')}\n`)
        return 0
      }

      case 'doctor': {
        if (args.positionals.length > 1) return usage('doctor takes at most one <item-id>')
        let config: Config | null = null
        try {
          config = loadConfig(configPath)
        } catch (e) {
          if (args.config) throw e
          // The other checks still work without a config, but a broken preview domain has to be said.
          if (errMsg(e).includes('previewDomain')) deps.stderr(`${errMsg(e)}\n`)
        }
        const dirs = config ? resolveDirs(config, deps.env) : { ...defaultPaths(deps.env) }
        const doctorDeps = deps.doctor ?? defaultDoctorDeps()
        const previewDomain = config?.previewDomain
          ? { domain: config.previewDomain.domain, tunnelId: readTunnelId(config.previewDomain.credentialsFile) }
          : undefined
        const store = createStateStore(dirs.stateFile, Date.now, { ...(config && legacyOriginOf(config) ? { legacyOrigin: legacyOriginOf(config)! } : {}) })
        store.load()
        const requests = store.list()
        if (requests.length === 0) {
          if (!previewDomain) {
            deps.stdout(`No tracked requests (${dirs.stateFile}); nothing to check.\n`)
            return 1
          }
          // The domain can be checked before there is any request.
          const domain = await checkDomain({ domain: previewDomain, logDir: dirs.logDir }, doctorDeps)
          deps.stdout(`No tracked requests (${dirs.stateFile}).\n${domain.line}\n`)
          return domain.ok ? 0 : 1
        }
        const want = args.positionals[0]
        let chosen: (typeof requests)[number]
        if (want === undefined) {
          if (requests.length > 1) return usage(`Several requests are tracked; say which:\n${requests.map((r) => `  nooted-runner doctor ${r.itemId}`).join('\n')}`)
          chosen = requests[0]!
        } else {
          const exact = requests.filter((r) => r.itemId === want)
          const found = exact.length ? exact : requests.filter((r) => r.itemId.startsWith(want))
          if (found.length === 0) return usage(`No tracked request matches ${want}.`)
          if (found.length > 1) return usage(`${want} matches several requests (${found.map((r) => r.itemId).join(', ')}); give more of the id.`)
          chosen = found[0]!
        }
        const report = await runDoctor(
          { request: chosen, portBase: config?.portBase ?? 4900, logDir: dirs.logDir, ...(previewDomain ? { previewDomain } : {}) },
          doctorDeps,
        )
        deps.stdout(report.lines.join('\n') + '\n')
        return report.ok ? 0 : 1
      }

      case 'adopt': {
        const itemId = args.positionals[0]
        if (!itemId || args.positionals.length > 1) return usage('adopt needs exactly one <item-id>')
        if (!/^[\w.-]+$/.test(itemId)) return usage(`Invalid item id: ${itemId}`)
        const config = loadConfig(configPath)
        const wantOrigin = originOption(args.origin, trustedOrigins(config))
        const all = (await listProjects(config)).filter((p) => !wantOrigin || p.origin === wantOrigin)
        let chosen: CliProject
        if (args.project) {
          const m = matchProjects(all, args.project)
          if (m.length === 0) {
            deps.stderr(`Project ${args.project} is not a configured project (known: ${all.map((p) => p.name ?? p.projectId).join(', ') || 'none'}).\n${notCloned(config, deps.env)}`)
            return 1
          }
          if (new Set(m.map((p) => p.origin)).size > 1) throw ambiguous(args.project, m)
          chosen = m[0]!
        } else if (all.length === 1) {
          chosen = all[0]!
        } else {
          return usage(
            all.length === 0
              ? `No projects resolve from the config; check the runner config and repo settings.\n${notCloned(config, deps.env)}`.trimEnd()
              : 'Several projects are configured: pass --project <id>',
          )
        }
        const dirs = resolveDirs(config, deps.env)
        const store = createStateStore(dirs.stateFile, Date.now, { ...(legacyOriginOf(config) ? { legacyOrigin: legacyOriginOf(config)! } : {}) })
        if (store.load() && store.get(requestKey(chosen.origin, itemId))) {
          deps.stdout(`${itemId} is already tracked.\n`)
          return 0
        }
        enqueueAdoption(dirs.stateDir, { itemId, projectId: chosen.projectId, origin: chosen.origin })
        deps.stdout(`Queued ${itemId} for project ${chosen.projectId} on ${chosen.origin}. The running \`nooted-runner run\` adopts it within a few seconds (or the next one at start-up).\n`)
        return 0
      }

      case 'init': {
        const key = args.positionals[0]
        if (!key || args.positionals.length > 1) return usage('init needs exactly one <project> (id or name)')
        const config = loadConfig(configPath)
        // A resolved project, else a global entry, else a watched repo (init is what produces the repo settings, so they may not exist yet).
        const wantOrigin = originOption(args.origin, trustedOrigins(config))
        const resolved = matchProjects((await listProjects(config)).filter((p) => !wantOrigin || p.origin === wantOrigin), key)
        if (new Set(resolved.map((p) => p.origin)).size > 1) throw ambiguous(key, resolved)
        const entry = config.projects.find((p) => p.id === key) ?? config.projects.find((p) => p.name === key)
        const repoPath = resolved[0]?.repo ?? entry?.repo ?? config.repos.find((r) => !isGitAddress(r) && (r === key || basename(r) === key))
        // What init writes is for a person to review and commit, which a clone of the runner's own cannot offer.
        const clones = readOnlyClones(config, deps.env)
        const sameRepo = (a: string) => a === key || repoName(a) === key || (isGitAddress(key) && parseKey(key) === parseKey(a))
        const byAddress = clones.entries().find((e) => (repoPath ? e.path === repoPath : sameRepo(e.address)))
        if (byAddress || (repoPath && clones.isManaged(repoPath))) {
          deps.stderr(
            `${byAddress?.address ?? repoPath} is a clone of the runner's own, so \`init\` writes nothing there. ` +
              'Run it on a checkout of your own, listed by path in `repos`, or commit the files in `.nooted/` by hand.\n',
          )
          return 1
        }
        if (!repoPath) {
          const known = [...config.projects.map((p) => p.name ?? p.id), ...config.repos]
          deps.stderr(`Project ${key} is not in the config (known: ${known.join(', ') || 'none'}).\n${notCloned(config, deps.env)}`)
          return 1
        }
        const model = resolved[0]?.model ?? entry?.model
        const initTrusted = trustedOrigins(config)
        const initOrigin = resolved[0]?.origin ?? wantOrigin ?? (initTrusted.length === 1 ? initTrusted[0] : undefined)
        const project = {
          id: resolved[0]?.projectId ?? entry?.id ?? key,
          ...((resolved[0]?.name ?? entry?.name) ? { name: (resolved[0]?.name ?? entry?.name)! } : {}),
          repo: repoPath,
          ...(model ? { model } : {}),
          ...(initOrigin ? { origin: initOrigin } : {}),
          ...(entry?.remote ? { remote: entry.remote } : {}),
        }
        const missing = preflight(deps.hasBinary, REQUIRED_BINARIES.filter((b) => b.name !== 'cloudflared'))
        if (missing.length) {
          deps.stderr(missing.join('\n') + '\n')
          return 1
        }
        const b = createBasics(config, { env: deps.env })
        const abort = new AbortController()
        const off = deps.onSignal(() => {
          abort.abort()
          b.agent.abortAll()
        })
        try {
          return await deps.runInit(
            {
              runTurn: (i) => b.agent.runTurn(i),
              spawner: b.spawner,
              worktrees: b.worktrees,
              slots: b.slots,
              preview: b.preview,
              logger: b.logger,
              say: (l) => deps.stdout(`${l}\n`),
              listRemotes: (r) => gitOps.listRemotes(b.spawner, r),
              logDir: b.dirs.logDir,
              turnTimeoutMs: config.turnTimeoutMs,
              signal: abort.signal,
              trustedOrigins: initTrusted,
            },
            project,
          )
        } finally {
          off()
          b.agent.abortAll()
        }
      }

      default:
        return usage(`Unknown command: ${args.command}`)
    }
  } catch (e) {
    if (e instanceof UsageError) return usage(e.message)
    if (e instanceof NeedsLoginError) {
      deps.stderr('Run `nooted-runner login`\n')
      return 1
    }
    deps.stderr(`${errMsg(e)}\n`)
    return 1
  }
}

if (import.meta.main) {
  void main(process.argv.slice(2)).then((code) => process.exit(code))
}
