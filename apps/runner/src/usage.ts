import type { Usage, UsageWindow } from '@nooted/shared/usage'
import type { Spawner } from './spawn.ts'

/**
 * How much of the Claude plan is used, from two outputs of Claude Code that Anthropic does not document
 * (checked on 2.1.358). Both parsers give nothing rather than guess when the shape is not the expected one.
 */

export type UsageWindows = { fiveHour?: UsageWindow; weekly?: UsageWindow }

const READ_TIMEOUT_MS = 30_000
/** Requests checked at the same time share one reading. */
const REUSE_MS = 30_000

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The JSON objects among the lines of a stream. */
export function jsonLines(stdout: string): Record<string, unknown>[] {
  return stdout.split('\n').flatMap((line) => {
    if (!line.startsWith('{')) return []
    try {
      const value: unknown = JSON.parse(line)
      return isRecord(value) ? [value] : []
    } catch {
      return []
    }
  })
}

/** Epoch ms from an ISO time, or from epoch seconds or milliseconds. */
function timeOf(v: unknown): number | null {
  const ms = typeof v === 'string' ? Date.parse(v) : typeof v === 'number' ? (v < 1e11 ? v * 1000 : v) : NaN
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : null
}

const percentOf = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(1000, v) : null)

/**
 * The `usage_report` of `claude -p /usage`. A window without a reset time isn't open. null when there is no
 * report of a plan, as with an API key.
 */
export function parseUsageReport(stdout: string, now: number): Usage | null {
  for (const message of jsonLines(stdout)) {
    const report = message.usage_report
    if (!isRecord(report) || !isRecord(report.rate_limits) || !Array.isArray(report.rate_limits.limits)) continue
    const limits = report.rate_limits.limits.filter(isRecord).filter((l) => l.kind === 'session' || l.kind === 'weekly_all')
    if (!limits.length) return null
    const usage: Usage = { readAt: now, fiveHour: null, weekly: null }
    for (const limit of limits) {
      const percent = percentOf(limit.percent)
      if (percent === null) return null
      const resetsAt = timeOf(limit.resets_at)
      usage[limit.kind === 'session' ? 'fiveHour' : 'weekly'] = resetsAt === null ? null : { percent, resetsAt }
    }
    return usage
  }
  return null
}

const WINDOW_NAMES: Record<keyof UsageWindows, RegExp> = {
  fiveHour: /^(five_?hour|5h|session)$/i,
  weekly: /^(seven_?day|7d|weekly|weekly_all)$/i,
}

/**
 * The figures of a `rate_limit_event` in a turn's output. Its shape has not been seen yet, so any object in it that
 * names a window (as its key or in a field) and carries how much is used and when it resets counts. `utilization`
 * up to 1 is read as a fraction, anything above as percent.
 */
export function parseRateLimitEvent(event: unknown): UsageWindows | null {
  const found: UsageWindows = {}
  const visit = (value: unknown, key: string, depth: number) => {
    if (depth > 4) return
    if (Array.isArray(value)) return value.forEach((v) => visit(v, '', depth + 1))
    if (!isRecord(value)) return
    const names = [key, value.type, value.kind, value.name, value.window, value.rateLimitType, value.rate_limit_type]
    const which = (['fiveHour', 'weekly'] as const).find((w) => names.some((n) => typeof n === 'string' && WINDOW_NAMES[w].test(n)))
    const utilization = percentOf(value.utilization)
    const percent = percentOf(value.percent) ?? percentOf(value.used_percentage) ?? (utilization !== null && utilization <= 1 ? utilization * 100 : utilization)
    const resetsAt = timeOf(value.resets_at ?? value.resetsAt)
    if (which && percent !== null && resetsAt !== null) found[which] = { percent: Math.round(percent * 10) / 10, resetsAt }
    for (const [k, v] of Object.entries(value)) visit(v, k, depth + 1)
  }
  visit(event, '', 0)
  return found.fiveHour || found.weekly ? found : null
}

export type UsageReader = {
  /** The plan's usage now, or null when it can't be read. Never rejects. */
  read(): Promise<Usage | null>
}

export function createUsageReader(deps: {
  spawner: Spawner
  /** A folder of the runner's own: no repository's settings apply there. The user's own hooks are turned off. */
  cwd: string
  /** The agent's environment. */
  env: NodeJS.ProcessEnv
  binary?: string
  now?: () => number
  timeoutMs?: number
  log?: { warn(m: string): void }
}): UsageReader {
  const now = deps.now ?? Date.now
  let last: { at: number; reading: Promise<Usage | null> } | null = null
  let warned = false

  async function run(): Promise<Usage | null> {
    let problem: string
    try {
      const r = await deps.spawner.run(
        deps.binary ?? 'claude',
        ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--mcp-config', '{"mcpServers":{}}', '--strict-mcp-config', '--settings', '{"disableAllHooks":true}'],
        { cwd: deps.cwd, env: deps.env, timeoutMs: deps.timeoutMs ?? READ_TIMEOUT_MS },
      )
      const usage = r.timedOut ? null : parseUsageReport(r.stdout, now())
      if (usage) {
        warned = false
        return usage
      }
      problem = r.timedOut ? 'it took too long' : `no usage report (exit ${r.code})`
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e)
    }
    // Once until it works again.
    if (!warned) deps.log?.warn(`could not read the plan's usage: ${problem}`)
    warned = true
    return null
  }

  return {
    read() {
      // abs: a clock that stepped back must not keep a reading for longer.
      if (!last || Math.abs(now() - last.at) >= REUSE_MS) last = { at: now(), reading: run() }
      return last.reading
    },
  }
}
