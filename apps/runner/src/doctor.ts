import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { originSlug } from './origin.ts'
import { classifyDomainAnswer, describeDomainProblem, previewName, sharedTunnelLog, type DomainInfo } from './preview-domain.ts'
import { ROUTER_HEADER } from './router.ts'
import type { TrackedRequest } from './state.ts'
import { classifyTunnelAnswer, probeUrl } from './tunnel-ready.ts'

export type DoctorDeps = {
  fetch: typeof fetch
  /** True/false when a runner process can be looked for on this platform; null when it cannot. */
  runnerProcess(): { running: boolean; pid?: number } | null
  exists(path: string): boolean
  /** Last lines of a text file; null when it cannot be read. */
  tail(path: string, lines: number): string[] | null
}

export type DoctorOptions = {
  request: TrackedRequest
  portBase: number
  logDir: string
  probeTimeoutMs?: number
  /** Set when previews are served under the user's own domain. */
  previewDomain?: DomainInfo
}

export type DoctorReport = { lines: string[]; ok: boolean }

/** The log files of a request (see log.ts: <logDir>/<originSlug>/<itemId>/<name>.log). */
export function requestLogPaths(logDir: string, r: Pick<TrackedRequest, 'origin' | 'itemId'>): Record<'runner' | 'agent' | 'preview' | 'tunnel', string> {
  const dir = join(logDir, originSlug(r.origin), r.itemId)
  return { runner: join(logDir, 'runner.log'), agent: join(dir, 'agent.log'), preview: join(dir, 'preview.log'), tunnel: join(dir, 'tunnel.log') }
}

/** Looks for a `cli.ts run` / `nooted-runner run` process through /proc (Linux); null elsewhere. */
export function findRunnerProcess(): { running: boolean; pid?: number } | null {
  let pids: string[]
  try {
    pids = readdirSync('/proc').filter((n) => /^\d+$/.test(n))
  } catch {
    return null
  }
  for (const pid of pids) {
    if (Number(pid) === process.pid) continue
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean)
      const i = args.findIndex((a) => /(^|\/)(cli\.ts|nooted-runner)$/.test(a))
      const rest = i >= 0 ? args.slice(i + 1) : []
      if (rest.includes('run') && !rest.some((x) => ['status', 'doctor', 'login', 'init', 'adopt'].includes(x))) return { running: true, pid: Number(pid) }
    } catch {
      // gone or unreadable
    }
  }
  return { running: false }
}

export function defaultDoctorDeps(): DoctorDeps {
  return {
    fetch: (...a) => fetch(...a),
    runnerProcess: findRunnerProcess,
    exists: existsSync,
    tail(path, n) {
      try {
        return readFileSync(path, 'utf8').trimEnd().split('\n').slice(-n)
      } catch {
        return null
      }
    },
  }
}

const oneLine = (s: string, max = 160) => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** Whether a name nobody uses under the preview domain reaches a runner's router: one PASS or FAIL line. */
export async function checkDomain(o: { domain: DomainInfo; logDir: string; probeTimeoutMs?: number }, deps: Pick<DoctorDeps, 'fetch'>): Promise<{ line: string; ok: boolean }> {
  const answer = await probeUrl(deps.fetch, `https://${previewName()}.${o.domain.domain}/`, o.probeTimeoutMs ?? 10_000)
  const v = classifyDomainAnswer(answer)
  if (v.kind === 'ok') return { line: `PASS  preview domain: an unused name under ${o.domain.domain} reaches a Nooted runner`, ok: true }
  return { line: `FAIL  preview domain: ${describeDomainProblem(v, o.domain, sharedTunnelLog(o.logDir))}`, ok: false }
}

/** One PASS/FAIL/SKIP line per check, then hints and the log paths. FAIL anywhere makes `ok` false. */
export async function runDoctor(o: DoctorOptions, deps: DoctorDeps): Promise<DoctorReport> {
  const r = o.request
  const timeout = o.probeTimeoutMs ?? 2000
  const lines: string[] = [`Request ${r.itemId} (${r.origin}, project ${r.projectId}, phase ${r.phase})`]
  let ok = true
  const check = (state: 'PASS' | 'FAIL' | 'SKIP', name: string, reason: string) => {
    if (state === 'FAIL') ok = false
    lines.push(`${state}  ${name}: ${reason}`)
  }
  const wantsPreview = r.phase === 'implementing' || r.phase === 'review' || r.phase === 'releasing' || r.phase === 'push_pending'

  // (a) a runner process
  const proc = deps.runnerProcess()
  if (proc === null) check('SKIP', 'runner process', 'cannot look for processes on this platform')
  else if (proc.running) check('PASS', 'runner process', `a \`nooted-runner run\` process is running${proc.pid ? ` (pid ${proc.pid})` : ''}`)
  else check('FAIL', 'runner process', 'no `nooted-runner run` process found; start it, nothing works on requests while it is stopped')

  // (b) the worktree
  if (!r.worktreePath) check(wantsPreview ? 'FAIL' : 'SKIP', 'worktree', 'none yet (the request is queued or not started)')
  else if (deps.exists(r.worktreePath)) check('PASS', 'worktree', r.worktreePath)
  else check('FAIL', 'worktree', `${r.worktreePath} does not exist`)

  // (c) the dev server
  let devOk = true
  if (r.slot === null) {
    devOk = !wantsPreview
    check(wantsPreview ? 'FAIL' : 'SKIP', 'dev server', 'no preview slot is assigned' + (wantsPreview ? '' : ' (not needed in this phase)'))
  } else {
    const url = `http://127.0.0.1:${o.portBase + r.slot}/`
    const a = await probeUrl(deps.fetch, url, timeout)
    if (a.kind === 'answer') check('PASS', 'dev server', `${url} answered HTTP ${a.status}`)
    else {
      devOk = false
      check('FAIL', 'dev server', `${url} did not answer (${oneLine(a.message)})`)
    }
  }

  if (o.previewDomain) {
    const domain = await checkDomain({ domain: o.previewDomain, logDir: o.logDir, ...(o.probeTimeoutMs ? { probeTimeoutMs: o.probeTimeoutMs } : {}) }, deps)
    if (!domain.ok) ok = false
    lines.push(domain.line)
  }

  // (d) the preview URL
  let tunnelOk = true
  if (!r.previewUrl) {
    tunnelOk = !wantsPreview
    check(wantsPreview ? 'FAIL' : 'SKIP', 'preview URL', wantsPreview ? 'not set yet; the runner publishes it as soon as the tunnel prints its address' : 'not set (not needed in this phase)')
  } else {
    const a = await probeUrl(deps.fetch, r.previewUrl, timeout)
    const verdict = classifyTunnelAnswer(a)
    if (verdict === 'up') check('PASS', 'preview URL', `${r.previewUrl} answered HTTP ${a.kind === 'answer' ? a.status : '?'}`)
    else {
      tunnelOk = false
      check(
        'FAIL',
        'preview URL',
        a.kind === 'answer' && a.headers[ROUTER_HEADER] === 'no-preview'
          ? `${r.previewUrl}: a Nooted runner answered that it has no preview there (the preview is not up, or another runner is on the same tunnel)`
          : a.kind === 'answer' && a.headers[ROUTER_HEADER] === 'unavailable'
          ? `${r.previewUrl}: the runner could not reach the dev server`
          : verdict === 'not_connected'
          ? `${r.previewUrl} answered HTTP ${a.kind === 'answer' ? a.status : '?'}: the tunnel is up but not connected yet`
          : `${r.previewUrl}: the tunnel is not reachable (${a.kind === 'error' ? oneLine(a.message) : '?'})`,
      )
    }
  }

  // (e) hints and logs
  const logs = requestLogPaths(o.logDir, r)
  // With a preview domain the one cloudflared writes to its own log.
  if (o.previewDomain) logs.tunnel = sharedTunnelLog(o.logDir)
  const tailOf = (label: string, path: string) => {
    const t = deps.tail(path, 5)
    lines.push(t ? `Last lines of ${label} (${path}):` : `No ${label} to show (${path} is missing or unreadable).`)
    if (t) for (const l of t) lines.push(`  ${l}`)
  }
  if (!devOk) {
    lines.push('The dev server is the problem: it is not answering locally.')
    tailOf('preview.log', logs.preview)
  } else if (!tunnelOk) {
    lines.push('The dev server works, so the tunnel is the problem (cloudflared may still be connecting, or cannot reach Cloudflare).')
    tailOf('tunnel.log', logs.tunnel)
  }
  lines.push('Logs:')
  for (const [name, path] of Object.entries(logs)) lines.push(`  ${`${name}.log`.padEnd(12)} ${path}`)
  return { lines, ok }
}
