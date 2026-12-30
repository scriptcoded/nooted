import { GO_MODELS } from '@nooted/shared/agent-settings'
import type { GoUsage, GoWindow } from '@nooted/shared/usage'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * OpenCode Go: its addresses, the owner's key, how much of the plan is used and what a turn costs. A turn on Go is
 * the same Claude Code, pointed there (see models.ts and agent.ts).
 */

/** What Claude Code gets as its base URL; it adds `/v1/messages` itself. */
export const GO_BASE_URL = 'https://opencode.ai/inference/go/anthropic'
export const GO_USAGE_URL = 'https://opencode.ai/inference/go/v1/usage'

// --- the key -----------------------------------------------------------------------------------

export const goKeyFile = (configDir: string): string => join(configDir, 'opencode-go.key')

/** The saved key, or null. Never rejects and never says what is in the file. */
export function readGoKey(file: string): string | null {
  try {
    return readFileSync(file, 'utf8').trim() || null
  } catch {
    return null
  }
}

/** Readable by its owner only, from the first byte on. */
export function writeGoKey(file: string, key: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  rmSync(tmp, { force: true })
  writeFileSync(tmp, `${key}\n`, { mode: 0o600, flag: 'wx' })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

/** False when there was none. */
export function removeGoKey(file: string): boolean {
  if (!existsSync(file)) return false
  rmSync(file)
  return true
}

// --- usage -------------------------------------------------------------------------------------

const READ_TIMEOUT_MS = 10_000
/** Requests checked at the same time share one reading. */
const REUSE_MS = 30_000

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** The answer of the usage address; null when it isn't the documented shape. */
export function parseGoUsage(body: unknown, now: number): GoUsage | null {
  if (!isRecord(body) || !isRecord(body.usage)) return null
  const window = (v: unknown): GoWindow | null | undefined => {
    if (v === undefined || v === null) return null
    if (!isRecord(v) || typeof v.percent !== 'number' || !Number.isFinite(v.percent) || v.percent < 0 || typeof v.resetsAt !== 'string') return undefined
    const resetsAt = Date.parse(v.resetsAt)
    if (!Number.isFinite(resetsAt) || resetsAt <= 0) return undefined
    return { percent: Math.min(1000, v.percent), resetsAt, ...(v.status === 'rate-limited' ? { limited: true } : {}) }
  }
  const { rolling, weekly, monthly } = body.usage
  const read = { fiveHour: window(rolling), weekly: window(weekly), monthly: window(monthly) }
  if (read.fiveHour === undefined || read.weekly === undefined || read.monthly === undefined) return null
  if (!read.fiveHour && !read.weekly && !read.monthly) return null
  return { readAt: now, fiveHour: read.fiveHour, weekly: read.weekly, monthly: read.monthly }
}

export type GoUsageRead =
  | { kind: 'ok'; usage: GoUsage }
  /** OpenCode doesn't take the key: it is wrong (401), or its workspace has no Go subscription (403). */
  | { kind: 'rejected'; status: number }
  | { kind: 'failed'; problem: string }

/** Never rejects, and no message holds the key. */
export async function fetchGoUsage(key: string, opts: { fetch?: typeof fetch; now?: () => number } = {}): Promise<GoUsageRead> {
  try {
    const res = await (opts.fetch ?? fetch)(GO_USAGE_URL, {
      headers: { authorization: `Bearer ${key}`, 'user-agent': 'nooted-runner' },
      redirect: 'error',
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    })
    if (res.status === 401 || res.status === 403) return { kind: 'rejected', status: res.status }
    if (!res.ok) return { kind: 'failed', problem: `OpenCode answered ${res.status}` }
    const usage = parseGoUsage(await res.json(), (opts.now ?? Date.now)())
    return usage ? { kind: 'ok', usage } : { kind: 'failed', problem: 'the answer had an unexpected shape' }
  } catch (e) {
    return { kind: 'failed', problem: e instanceof Error ? e.message.replaceAll(key, '[redacted]') : 'the request failed' }
  }
}

/** What the runner needs of OpenCode Go to work there. */
export type GoAccess = {
  /** The key as it is saved now, or null. */
  key(): string | null
  /** Go's usage with that key; a reading is shared for a short while. */
  usage(key: string): Promise<GoUsageRead>
  /** The settings folder of Go sessions, the runner's own: no Claude sign-in or user settings are in it. */
  configDir: string
}

export function createGoAccess(deps: {
  keyFile: string
  configDir: string
  fetch?: typeof fetch
  now?: () => number
  log?: { warn(m: string): void }
}): GoAccess {
  const now = deps.now ?? Date.now
  let last: { key: string; at: number; read: Promise<GoUsageRead> } | null = null
  let warned = false

  async function run(key: string): Promise<GoUsageRead> {
    const read = await fetchGoUsage(key, { ...(deps.fetch ? { fetch: deps.fetch } : {}), now })
    // Once until it works again.
    if (read.kind !== 'ok' && !warned) {
      deps.log?.warn(
        read.kind === 'rejected'
          ? `OpenCode does not take the Go key (HTTP ${read.status}); enter it again with \`nooted-runner go-key\``
          : `could not read OpenCode Go's usage: ${read.problem}`,
      )
    }
    warned = read.kind !== 'ok'
    return read
  }

  return {
    key: () => readGoKey(deps.keyFile),
    usage(key) {
      // abs: a clock that stepped back must not keep a reading for longer.
      if (!last || last.key !== key || Math.abs(now() - last.at) >= REUSE_MS) last = { key, at: now(), read: run(key) }
      return last.read
    },
    configDir: deps.configDir,
  }
}

// --- cost --------------------------------------------------------------------------------------

type Tokens = { input: number; output: number; cacheRead: number }

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)

/** A model the list doesn't have is priced like the dearest it has, so that the limit still works. */
const dearest = GO_MODELS.reduce((a, b) => (b.price.output > a.price.output ? b : a))

/** Monday to Friday, 01:00 to 04:00 and 06:00 to 10:00 UTC. */
export function isPeak(at: number): boolean {
  const d = new Date(at)
  const hour = d.getUTCHours()
  return d.getUTCDay() >= 1 && d.getUTCDay() <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))
}

/**
 * The dollars of a turn at Go's list prices, from the lines of its output: the `modelUsage` of the result, which
 * includes subagents, or without it the usage of the single messages. Cache writes count as input. A turn that
 * starts or ends in peak hours is counted at the peak price.
 */
export function goCost(messages: Record<string, unknown>[], startedAt: number, endedAt: number): number {
  const byModel: [string, Tokens][] = []
  const result = messages.findLast((m) => m.type === 'result')
  if (isRecord(result?.modelUsage)) {
    for (const [model, u] of Object.entries(result.modelUsage)) {
      if (isRecord(u)) byModel.push([model, { input: count(u.inputTokens) + count(u.cacheCreationInputTokens), output: count(u.outputTokens), cacheRead: count(u.cacheReadInputTokens) }])
    }
  }
  if (!byModel.length) {
    // A message is written once for each of its parts, with the same id and usage.
    const single = new Map<unknown, [string, Tokens]>()
    for (const m of messages) {
      const message = m.type === 'assistant' && isRecord(m.message) ? m.message : null
      const u = message && isRecord(message.usage) ? message.usage : null
      if (!message || !u) continue
      single.set(message.id ?? m, [
        String(message.model ?? ''),
        { input: count(u.input_tokens) + count(u.cache_creation_input_tokens), output: count(u.output_tokens), cacheRead: count(u.cache_read_input_tokens) },
      ])
    }
    byModel.push(...single.values())
  }
  const peak = isPeak(startedAt) || isPeak(endedAt)
  return byModel.reduce((sum, [id, t]) => {
    const model = GO_MODELS.find((m) => m.id === id) ?? dearest
    const dollars = (t.input * model.price.input + t.output * model.price.output + t.cacheRead * model.price.cacheRead) / 1_000_000
    return sum + dollars * (peak && model.peak ? 2 : 1)
  }, 0)
}
