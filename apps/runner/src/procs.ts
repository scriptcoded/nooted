import type { Logger, LogSink } from './log.ts'
import { shell, startShell, type RunningProcess, type RunResult, type Spawner } from './spawn.ts'

export class SlotsExhaustedError extends Error {
  constructor(count: number) {
    super(`No free preview slot (all ${count} in use)`)
    this.name = 'SlotsExhaustedError'
  }
}

export type SlotAllocator = {
  /** Lowest free slot and its port (portBase + slot). Throws SlotsExhaustedError. */
  allocate(): { slot: number; port: number }
  /** Marks a slot used (recovery from persisted state). Throws if out of range. */
  reserve(slot: number): { slot: number; port: number }
  /**
   * Frees a slot. Call ONLY after teardown has completed, so a late teardown
   * cannot collide with a new preview using the same slot/port.
   */
  release(slot: number): void
  portFor(slot: number): number
  inUse(): number[]
}

export function createSlotAllocator(opts: { portBase: number; portCount: number }): SlotAllocator {
  const used = new Set<number>()
  const portFor = (slot: number) => opts.portBase + slot
  return {
    allocate() {
      for (let slot = 0; slot < opts.portCount; slot++) {
        if (!used.has(slot)) {
          used.add(slot)
          return { slot, port: portFor(slot) }
        }
      }
      throw new SlotsExhaustedError(opts.portCount)
    },
    reserve(slot) {
      if (!Number.isInteger(slot) || slot < 0 || slot >= opts.portCount) throw new RangeError(`Slot ${slot} is outside 0..${opts.portCount - 1}`)
      used.add(slot)
      return { slot, port: portFor(slot) }
    },
    release(slot) {
      used.delete(slot)
    },
    portFor,
    inUse: () => [...used].sort((a, b) => a - b),
  }
}

/** Manifest env first; NOOTED_* always win. NOOTED_PREVIEW_HOST is set only when the preview's host name is known. */
export function isolationEnv(opts: {
  slot: number
  port: number
  itemId: string
  manifestEnv?: Record<string, string>
  previewHost?: string | undefined
}): Record<string, string> {
  const { NOOTED_PREVIEW_HOST: _, ...manifestEnv } = opts.manifestEnv ?? {}
  return {
    ...manifestEnv,
    ...(opts.previewHost ? { NOOTED_PREVIEW_HOST: opts.previewHost } : {}),
    NOOTED_SLOT: String(opts.slot),
    NOOTED_PORT: String(opts.port),
    NOOTED_ITEM: opts.itemId,
  }
}

/** The runner's own sign-in to Claude: for agent turns (see agentEnv), not for the code a repo's commands run. */
const CLAUDE_CREDENTIALS = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN']

/**
 * The environment of a preview command: the runner's own, without its Claude credentials and without a preview host it
 * did not set, plus the isolation env (which wins, so a manifest may set those names itself).
 */
export function commandEnv(isolation: Record<string, string>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { NOOTED_PREVIEW_HOST: _, ...own } = base
  for (const name of CLAUDE_CREDENTIALS) delete own[name]
  return { ...own, ...isolation }
}

export type WaitReadyOptions = {
  port: number
  path?: string
  timeoutSeconds: number
  /** When given, readiness aborts as soon as it exits. */
  process?: RunningProcess
  fetch?: (url: string) => Promise<{ status: number }>
  sleep?: (ms: number) => Promise<void>
  /** Clock for the deadline (default Date.now); inject together with sleep for a fake clock. */
  now?: () => number
  intervalMs?: number
}

/** A `requires` check that did not pass. `code` is -1 when it was killed (e.g. timeout); `output` is the last ~20 lines of stdout+stderr. */
export type FailedCheck = { name: string; check: string; code: number; output: string }

const OUTPUT_TAIL_LINES = 20

/** The last `lines` non-empty-trailing lines of the text, trimmed. */
export function tailLines(text: string, lines = OUTPUT_TAIL_LINES): string {
  return text.trim().split('\n').slice(-lines).join('\n').trim()
}

/** Human text for a failed check: `Required service check "x" failed (exit 1): cmd`, then the output tail indented. */
export function describeFailedCheck(f: FailedCheck, indent = '  '): string {
  const head = `Required service check "${f.name}" failed (exit ${f.code}): ${f.check}`
  return f.output ? `${head}\n${f.output.split('\n').map((l) => indent + l).join('\n')}` : head
}

export type PreviewRunner = {
  /** Runs each check via `sh -c`; returns the checks that failed (non-zero exit, or timed out), with the exit code and the output tail. */
  runChecks(requires: { name: string; check: string }[], cwd: string, env: NodeJS.ProcessEnv): Promise<FailedCheck[]>
  /** install/setup/teardown/test. Times out (kills the group) after timeoutMs; check `code`/`timedOut`. */
  runStep(command: string, cwd: string, env: NodeJS.ProcessEnv, logSink: LogSink, timeoutMs: number): Promise<RunResult>
  /** Dev server as a process-group leader; kill() reaps the whole tree. */
  startServer(command: string, cwd: string, env: NodeJS.ProcessEnv, logSink: LogSink): RunningProcess
  /**
   * Polls http://127.0.0.1:<port><path> until ANY HTTP response with status < 500
   * arrives (a 404 means the server is up), or throws on timeout / early exit.
   */
  waitReady(opts: WaitReadyOptions): Promise<void>
}

export function createPreviewRunner(deps: { spawner: Spawner; log: Logger }): PreviewRunner {
  const { spawner, log } = deps
  return {
    async runChecks(requires, cwd, env) {
      const failed: FailedCheck[] = []
      for (const r of requires) {
        const res = await shell(spawner, r.check, { cwd, env, timeoutMs: 30_000 })
        if (res.code !== 0) {
          failed.push({ name: r.name, check: r.check, code: res.code, output: tailLines(`${res.stdout}\n${res.stderr}`) })
          log.warn(`Required check "${r.name}" failed (exit ${res.code})`)
        }
      }
      return failed
    },
    runStep(command, cwd, env, logSink, timeoutMs) {
      return shell(spawner, command, { cwd, env, logTo: logSink, timeoutMs })
    },
    startServer(command, cwd, env, logSink) {
      return startShell(spawner, command, { cwd, env, logTo: logSink })
    },
    async waitReady(o) {
      const doFetch =
        o.fetch ?? ((url: string) => fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) }))
      const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
      const now = o.now ?? Date.now
      const interval = o.intervalMs ?? 500
      const path = o.path ?? '/'
      const url = `http://127.0.0.1:${o.port}${path.startsWith('/') ? path : `/${path}`}`
      const deadline = now() + o.timeoutSeconds * 1000
      let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null
      void o.process?.exited.then(
        (e) => (exit = e),
        () => (exit = { code: null, signal: null }),
      )
      for (;;) {
        // Let a just-resolved exit promise settle before probing.
        await Promise.resolve()
        if (exit) {
          const e = exit as { code: number | null; signal: NodeJS.Signals | null }
          throw new Error(`Dev server exited before becoming ready (exit code ${e.code ?? 'none'}${e.signal ? `, signal ${e.signal}` : ''})`)
        }
        try {
          const res = await doFetch(url)
          if (res.status < 500) return
        } catch {
          // not listening yet
        }
        if (now() >= deadline) throw new Error(`Dev server did not answer ${url} within ${o.timeoutSeconds}s`)
        await sleep(interval)
      }
    },
  }
}
